import { afterAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { adminQuery, closePool, resolveLocalDbUrl, seedMember, seedStudio } from "./helpers/harness";
import { readStoredInstant, waitUntilBlocked } from "./helpers/waitlist-concurrency";
import { readFileSync } from "node:fs";
import path from "node:path";

afterAll(async () => {
  await closePool();
});

const TABLES = [
  "public.new_client_waitlist_entry_preferences",
  "public.new_client_waitlist_preference_grants",
  "public.studio_waitlist_admission_policy",
] as const;

const COMMANDS = [
  "public.admit_new_client_waitlist_entry(uuid,uuid,uuid,uuid,date,date,smallint[],integer,integer,uuid)",
  "public.create_practitioner_waitlist_entry(uuid,uuid,text,text,text,text)",
  "public.import_legacy_waitlist_entry(uuid,uuid,text,text,timestamptz,text,text)",
  "public.set_waitlist_entry_availability(uuid,uuid,uuid,text)",
  "public.issue_waitlist_preference_grant(uuid,uuid,uuid,integer)",
  "public.revoke_waitlist_preference_grant(uuid,uuid,uuid)",
  "public.redeem_waitlist_preference_grant(text,text)",
  "public.set_studio_waitlist_admission_policy(uuid,uuid,jsonb,integer,integer)",
  "public.claim_new_client_waitlist_entries_ordered(uuid,uuid,uuid[])",
  "public.service_is_bookable_by_new_client(boolean,text,text)",
] as const;

let n = 0;
const uniqueEmail = (label: string) => `${label}-${Date.now()}-${n++}@harness.local`;

type Seeded = { studioId: string; userId: string };

async function openRound(studio: Seeded, allowance: number): Promise<string> {
  const res = await adminQuery(
    `select * from public.open_new_client_waitlist_admission_round($1,$2,$3)`,
    [studio.studioId, studio.userId, allowance],
  );
  expect(res.rows[0].result, "the fixture must actually open a round").toBe("opened");
  expect(res.rows[0].round_id).not.toBeNull();
  return res.rows[0].round_id as string;
}

const MIGRATION_SQL = readFileSync(
  path.join(process.cwd(), "supabase", "migrations", "0193_waitlist_admission_authority.sql"),
  "utf8",
);

const CREATED_FUNCTIONS: readonly string[] = (() => {
  const re = /^create (?:or replace )?function public\.([a-z_]+)\s*\(/gm;
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(MIGRATION_SQL)) !== null) found.add(m[1]!);
  return [...found].sort();
})();

const GRANTED_IN_MIGRATION = (() => {
  const re = /grant execute on function (public\.[a-z_]+)\(([^)]*)\) to service_role;/g;
  const found: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(MIGRATION_SQL)) !== null) {
    found.push(`${m[1]}(${m[2]!.split(",").map((a) => a.trim()).join(",")})`);
  }
  return found.map((sig) =>
    sig === "public.admit_new_client_waitlist_entry(uuid,uuid,uuid,uuid,date,date,smallint[],integer)"
      ? "public.admit_new_client_waitlist_entry(uuid,uuid,uuid,uuid,date,date,smallint[],integer,integer,uuid)"
      : sig,
  );
})();

type LiveFunction = {
  oid: number;
  signature: string;
  isTrigger: boolean;
  anon: boolean;
  auth: boolean;
  svc: boolean;
  acl: string;
};

async function liveFunctionsFor(name: string): Promise<LiveFunction[]> {
  const res = await adminQuery(
    `select p.oid                                            as oid,
            p.oid::regprocedure::text                        as signature,
            p.prorettype = 'pg_catalog.trigger'::regtype    as is_trigger,
            has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as auth,
            has_function_privilege('service_role', p.oid, 'execute') as svc,
            coalesce(array_to_string(p.proacl, ','), '(default)') as acl
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = $1`,
    [name],
  );
  return res.rows.map((r) => ({
    oid: Number(r.oid),
    signature: r.signature as string,
    isTrigger: r.is_trigger as boolean,
    anon: r.anon as boolean,
    auth: r.auth as boolean,
    svc: r.svc as boolean,
    acl: String(r.acl),
  }));
}

describe("the live privilege frontier is derived from 0193's functions", () => {
  it("finds the migration's function definitions at all", () => {
    expect(CREATED_FUNCTIONS.length).toBeGreaterThanOrEqual(10);
    expect(CREATED_FUNCTIONS).toContain("admit_new_client_waitlist_entry");
    expect(CREATED_FUNCTIONS).toContain("new_client_waitlist_entries_server_timestamps");
    expect(CREATED_FUNCTIONS.length).toBeGreaterThan(GRANTED_IN_MIGRATION.length);
  });

  it("every function 0193 creates exists in PostgreSQL and is disposed by class", async () => {
    const seen: string[] = [];
    for (const name of CREATED_FUNCTIONS) {
      const live = await liveFunctionsFor(name);
      expect(live.length, `0193 creates ${name} but PostgreSQL has no such function`).toBeGreaterThan(0);
      for (const fn of live) {
        seen.push(fn.signature);

        expect(fn.acl, `${fn.signature} must carry an explicit ACL`).not.toBe("(default)");
        expect(fn.acl, `${fn.signature} must not grant PUBLIC`).not.toMatch(/(^|,)=X/);

        expect(fn.anon, `anon must not execute ${fn.signature}`).toBe(false);
        expect(fn.auth, `authenticated must not execute ${fn.signature}`).toBe(false);

        if (fn.isTrigger) {
          expect(fn.svc, `service_role must not execute trigger function ${fn.signature}`).toBe(false);
        } else {
          expect(fn.svc, `service_role must execute ${fn.signature}`).toBe(true);
        }
      }
    }
    expect(seen.length).toBeGreaterThanOrEqual(CREATED_FUNCTIONS.length);
  });

  it("the commands PostgreSQL lets service_role run are exactly the ones 0193 grants", async () => {
    const liveCommands = new Map<number, string>();
    for (const name of CREATED_FUNCTIONS) {
      for (const fn of await liveFunctionsFor(name)) {
        if (!fn.isTrigger) liveCommands.set(fn.oid, fn.signature);
      }
    }

    const grantedOids = new Map<number, string>();
    for (const sig of GRANTED_IN_MIGRATION) {
      const res = await adminQuery(
        `select $1::regprocedure::oid as oid, $1::regprocedure::text as signature`,
        [sig],
      );
      grantedOids.set(Number(res.rows[0].oid), res.rows[0].signature as string);
    }

    expect(
      [...liveCommands.values()].sort(),
      "the live command set and the granted set must agree",
    ).toEqual([...grantedOids.values()].sort());
  });

  it("every command the migration grants is in this file's live-ACL matrix", () => {
    const asserted = [...COMMANDS].map((c) => c.replace(/\s+/g, "")).sort();
    expect(asserted, "a granted command missing here is a command nothing proves").toEqual(
      [...GRANTED_IN_MIGRATION].sort(),
    );
  });
});

describe("privileges are what the migration wrote, not what Supabase defaults gave", () => {
  it.each(TABLES)("anon holds nothing at all on %s", async (table) => {
    const res = await adminQuery(
      `select has_table_privilege('anon',$1,'select') as sel,
              has_table_privilege('anon',$1,'insert') as ins,
              has_table_privilege('anon',$1,'update') as upd,
              has_table_privilege('anon',$1,'delete') as del`,
      [table],
    );
    expect(res.rows[0]).toEqual({ sel: false, ins: false, upd: false, del: false });
  });

  it.each(TABLES)("authenticated may read %s by column, never whole-table, never write", async (table) => {
    const res = await adminQuery(
      `select has_table_privilege('authenticated',$1,'select') as whole,
              has_any_column_privilege('authenticated',$1,'select') as cols,
              has_table_privilege('authenticated',$1,'insert') as ins,
              has_table_privilege('authenticated',$1,'update') as upd,
              has_table_privilege('authenticated',$1,'delete') as del`,
      [table],
    );
    expect(res.rows[0]).toEqual({
      whole: false,
      cols: true,
      ins: false,
      upd: false,
      del: false,
    });
  });

  it.each(TABLES)("service_role holds NO privilege on %s — only on the commands", async (table) => {
    for (const priv of ["select", "insert", "update", "delete"]) {
      const res = await adminQuery(`select has_table_privilege('service_role',$1,$2) as ok`, [
        table,
        priv,
      ]);
      expect(res.rows[0].ok, `service_role must not hold ${priv} on ${table}`).toBe(false);
    }
  });

  it("hides token_hash from authenticated while leaving the rest readable", async () => {
    const res = await adminQuery(
      `select has_column_privilege('authenticated','public.new_client_waitlist_preference_grants','token_hash','select') as hash,
              has_column_privilege('authenticated','public.new_client_waitlist_preference_grants','expires_at','select') as expires`,
    );
    expect(res.rows[0]).toEqual({ hash: false, expires: true });
  });

  it.each(COMMANDS)("no browser role may execute %s", async (fn) => {
    const res = await adminQuery(
      `select has_function_privilege('anon',$1,'execute') as anon,
              has_function_privilege('authenticated',$1,'execute') as auth,
              has_function_privilege('service_role',$1,'execute') as svc`,
      [fn],
    );
    expect(res.rows[0]).toEqual({ anon: false, auth: false, svc: true });
  });
});

describe("admission policy is owner-only", () => {
  it("refuses an ordinary member and writes nothing", async () => {
    const studio = await seedStudio("admit-member");
    const member = await seedMember(studio, "admit-plain");

    const res = await adminQuery(
      `select public.set_studio_waitlist_admission_policy($1,$2,$3::jsonb,$4,$5) as r`,
      [studio.studioId, member.userId, JSON.stringify({ weights: {} }), 3, 10],
    );
    expect(res.rows[0].r).toBe("not_owner");

    const rows = await adminQuery(
      `select count(*)::int as n from public.studio_waitlist_admission_policy where studio_id = $1`,
      [studio.studioId],
    );
    expect(rows.rows[0].n).toBe(0);
  });

  it("refuses an owner of a DIFFERENT studio", async () => {
    const a = await seedStudio("admit-a");
    const b = await seedStudio("admit-b");
    const res = await adminQuery(
      `select public.set_studio_waitlist_admission_policy($1,$2,$3::jsonb,$4,$5) as r`,
      [a.studioId, b.userId, JSON.stringify({ weights: {} }), 1, 2],
    );
    expect(res.rows[0].r).toBe("not_a_member");
  });

  it("accepts the studio's own owner", async () => {
    const studio = await seedStudio("admit-owner");
    const res = await adminQuery(
      `select public.set_studio_waitlist_admission_policy($1,$2,$3::jsonb,$4,$5) as r`,
      [studio.studioId, studio.userId, JSON.stringify({ weights: { waitingTime: 1 } }), 3, 5],
    );
    expect(res.rows[0].r).toBe("set");
  });
});

describe("entry origin and provenance", () => {
  it("records a practitioner-created entry with its creator", async () => {
    const studio = await seedStudio("admit-manual");
    const res = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,$3,$4,$5,$6)`,
      [studio.studioId, studio.userId, "Walk In", uniqueEmail("walkin"), "555", "weekdays"],
    );
    expect(res.rows[0].result).toBe("created");

    const row = await adminQuery(
      `select e.source, e.joined_at_provenance,
              e.created_by_practitioner_id is not null as has_creator,
              p.preference, p.source as pref_source
         from public.new_client_waitlist_entries e
         left join public.new_client_waitlist_entry_preferences p on p.entry_id = e.id
        where e.id = $1`,
      [res.rows[0].entry_id],
    );
    expect(row.rows[0]).toEqual({
      source: "practitioner",
      joined_at_provenance: "operator_supplied",
      has_creator: true,
      preference: "weekdays",
      pref_source: "practitioner",
    });
  });

  it("preserves an imported join date instead of stamping today", async () => {
    const studio = await seedStudio("admit-legacy");
    const past = new Date(Date.now() - 240 * 86_400_000);
    const res = await adminQuery(
      `select * from public.import_legacy_waitlist_entry($1,$2,$3,$4,$5,$6,null)`,
      [studio.studioId, studio.userId, "Legacy Person", uniqueEmail("legacy"), past, "operator_supplied"],
    );
    expect(res.rows[0].result).toBe("imported");

    const row = await adminQuery(
      `select joined_at, joined_at_provenance from public.new_client_waitlist_entries where id = $1`,
      [res.rows[0].entry_id],
    );
    expect(new Date(row.rows[0].joined_at).toISOString()).toBe(past.toISOString());
    expect(row.rows[0].joined_at_provenance).toBe("operator_supplied");
  });

  it("still forces joined_at for the public path", async () => {
    const studio = await seedStudio("admit-public");
    const email = uniqueEmail("public");
    await adminQuery(
      `insert into public.new_client_waitlist_entries (studio_id, name, email, source, joined_at)
       values ($1,'Public Person',$2,'public_booking', now() - interval '300 days')`,
      [studio.studioId, email],
    );
    const row = await adminQuery(
      `select joined_at > now() - interval '1 minute' as fresh
         from public.new_client_waitlist_entries where email = $1`,
      [email],
    );
    expect(row.rows[0].fresh).toBe(true);
  });

  it.each([
    ["form", "invalid_provenance"],
    [null, "invalid_provenance"],
  ])("refuses an import claiming provenance %s", async (prov, expected) => {
    const studio = await seedStudio("admit-prov");
    const res = await adminQuery(
      `select ri.result from public.import_legacy_waitlist_entry($1,$2,$3,$4,$5,$6,null) ri`,
      [studio.studioId, studio.userId, "X", uniqueEmail("prov"), new Date(Date.now() - 86_400_000), prov],
    );
    expect(res.rows[0].result).toBe(expected);
  });

  it("has no defaulting path for a missing or future join date", async () => {
    const studio = await seedStudio("admit-date");
    const missing = await adminQuery(
      `select ri.result from public.import_legacy_waitlist_entry($1,$2,$3,$4,null,'operator_supplied',null) ri`,
      [studio.studioId, studio.userId, "X", uniqueEmail("nodate")],
    );
    expect(missing.rows[0].result).toBe("joined_at_required");

    const future = await adminQuery(
      `select ri.result from public.import_legacy_waitlist_entry($1,$2,$3,$4,now() + interval '2 days','operator_supplied',null) ri`,
      [studio.studioId, studio.userId, "X", uniqueEmail("future")],
    );
    expect(future.rows[0].result).toBe("joined_at_in_future");
  });

  it("stamps an UNKNOWN-provenance import with the server clock, not the caller's date", async () => {
    const studio = await seedStudio("unknown-clock");
    const ancient = new Date(Date.now() - 5 * 365 * 86_400_000);
    const res = await adminQuery(
      `select * from public.import_legacy_waitlist_entry($1,$2,'Forged',$3,$4,'unknown',null)`,
      [studio.studioId, studio.userId, uniqueEmail("forged"), ancient],
    );
    expect(res.rows[0].result).toBe("imported");

    const row = await adminQuery(
      `select joined_at, joined_at_provenance,
              joined_at > now() - interval '5 minutes' as stamped_now
         from public.new_client_waitlist_entries where id = $1`,
      [res.rows[0].entry_id],
    );
    expect(new Date(row.rows[0].joined_at).getTime()).not.toBe(ancient.getTime());
    expect(row.rows[0].stamped_now, "unknown imports anchor at import time").toBe(true);
    expect(row.rows[0].joined_at_provenance).toBe("unknown");
  });

  it("an unknown import cannot jump a genuinely older waiting entry", async () => {
    const studio = await seedStudio("unknown-noqueue");
    const real = await adminQuery(
      `select * from public.import_legacy_waitlist_entry($1,$2,'Real',$3,$4,'operator_supplied',null)`,
      [studio.studioId, studio.userId, uniqueEmail("real"), new Date(Date.now() - 86_400_000)],
    );
    expect(real.rows[0].result).toBe("imported");

    await adminQuery(
      `select * from public.import_legacy_waitlist_entry($1,$2,'Forged',$3,$4,'unknown',null)`,
      [studio.studioId, studio.userId, uniqueEmail("forged2"), new Date(Date.now() - 5 * 365 * 86_400_000)],
    );

    const order = await adminQuery(
      `select name from public.new_client_waitlist_entries
        where studio_id = $1 and status = 'waiting' order by joined_at, id`,
      [studio.studioId],
    );
    expect(order.rows.map((r: { name: string }) => r.name)).toEqual(["Real", "Forged"]);
  });

  it("keeps operator_supplied dates authoritative and still validated", async () => {
    const studio = await seedStudio("operator-unchanged");
    const asserted = new Date(Date.now() - 200 * 86_400_000);
    const ok = await adminQuery(
      `select * from public.import_legacy_waitlist_entry($1,$2,'Known',$3,$4,'operator_supplied',null)`,
      [studio.studioId, studio.userId, uniqueEmail("known"), asserted],
    );
    const kept = await adminQuery(
      `select joined_at from public.new_client_waitlist_entries where id = $1`,
      [ok.rows[0].entry_id],
    );
    expect(new Date(kept.rows[0].joined_at).toISOString()).toBe(asserted.toISOString());

    const missing = await adminQuery(
      `select ri.result from public.import_legacy_waitlist_entry($1,$2,'X',$3,null,'operator_supplied',null) ri`,
      [studio.studioId, studio.userId, uniqueEmail("missing")],
    );
    expect(missing.rows[0].result).toBe("joined_at_required");

    const future = await adminQuery(
      `select ri.result from public.import_legacy_waitlist_entry($1,$2,'X',$3,now() + interval '2 days','operator_supplied',null) ri`,
      [studio.studioId, studio.userId, uniqueEmail("future")],
    );
    expect(future.rows[0].result).toBe("joined_at_in_future");
  });

  it("still refuses a nameless legacy row — name stays required", async () => {
    const studio = await seedStudio("admit-noname");
    const res = await adminQuery(
      `select ri.result from public.import_legacy_waitlist_entry($1,$2,'   ',$3,$4,'operator_supplied',null) ri`,
      [studio.studioId, studio.userId, uniqueEmail("noname"), new Date(Date.now() - 86_400_000)],
    );
    expect(res.rows[0].result).toBe("invalid_input");
  });
});

describe("the database refuses an incoherent row regardless of which command wrote it", () => {
  async function codeOf(sql: string, params: unknown[]): Promise<string> {
    try {
      await adminQuery(sql, params);
      return "NO_ERROR";
    } catch (e) {
      return (e as { code?: string }).code ?? "UNKNOWN";
    }
  }

  it("rejects an operator-originated entry with no creator", async () => {
    const studio = await seedStudio("admit-chk1");
    expect(
      await codeOf(
        `insert into public.new_client_waitlist_entries (studio_id,name,email,source,joined_at_provenance)
         values ($1,'N',$2,'practitioner','operator_supplied')`,
        [studio.studioId, uniqueEmail("chk1")],
      ),
    ).toBe("23514");
  });

  it("rejects a confirmation that predates the value it confirms", async () => {
    const studio = await seedStudio("admit-chk2");
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'N',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("chk2")],
    );
    expect(
      await codeOf(
        `insert into public.new_client_waitlist_entry_preferences
           (entry_id,studio_id,preference,stated_at,confirmed_at,source)
         values ($1,$2,'both', now(), now() - interval '1 day','public_form')`,
        [entry.rows[0].entry_id, studio.studioId],
      ),
    ).toBe("23514");
  });

  it("rejects a token-authenticated answer attributed to a practitioner", async () => {
    const studio = await seedStudio("admit-chk3");
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'N',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("chk3")],
    );
    expect(
      await codeOf(
        `insert into public.new_client_waitlist_entry_preferences
           (entry_id,studio_id,preference,stated_at,confirmed_at,source,recorded_by_practitioner_id)
         values ($1,$2,'both', now(), now(),'prospect_link',$3)`,
        [entry.rows[0].entry_id, studio.studioId, studio.practitionerId],
      ),
    ).toBe("23514");
  });
});

describe("the prospect's token moves their preference and nothing else", () => {
  async function seedEntry(label: string) {
    const studio = await seedStudio(label);
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,'weekdays')`,
      [studio.studioId, studio.userId, uniqueEmail(label)],
    );
    return { studio, entryId: entry.rows[0].entry_id as string };
  }

  it("permits only one live grant per entry", async () => {
    const { studio, entryId } = await seedEntry("admit-tok1");
    const first = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(first.rows[0].result).toBe("issued");
    expect(first.rows[0].raw_token).toMatch(/^[a-f0-9]{64}$/);

    const second = await adminQuery(
      `select gi.result from public.issue_waitlist_preference_grant($1,$2,$3,24) gi`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(second.rows[0].result).toBe("grant_already_live");
  });

  it("records the answer without touching lifecycle state", async () => {
    const { studio, entryId } = await seedEntry("admit-tok2");
    const grant = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    const before = await adminQuery(
      `select status, claimed_at, claimed_by_practitioner_id, invited_at, joined_at
         from public.new_client_waitlist_entries where id = $1`,
      [entryId],
    );

    const redeemed = await adminQuery(`select public.redeem_waitlist_preference_grant($1,$2) as r`, [
      grant.rows[0].raw_token,
      "weekends",
    ]);
    expect(redeemed.rows[0].r).toBe("accepted");

    const pref = await adminQuery(
      `select preference, source, recorded_by_practitioner_id
         from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(pref.rows[0]).toEqual({
      preference: "weekends",
      source: "prospect_link",
      recorded_by_practitioner_id: null,
    });

    const after = await adminQuery(
      `select status, claimed_at, claimed_by_practitioner_id, invited_at, joined_at
         from public.new_client_waitlist_entries where id = $1`,
      [entryId],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it("answers every failure mode with the identical refusal", async () => {
    const { studio, entryId } = await seedEntry("admit-tok3");
    const grant = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    const token = grant.rows[0].raw_token as string;
    await adminQuery(`select public.redeem_waitlist_preference_grant($1,'both') as r`, [token]);

    for (const candidate of [token, "a".repeat(64), "not-a-token"]) {
      const res = await adminQuery(`select public.redeem_waitlist_preference_grant($1,'both') as r`, [
        candidate,
      ]);
      expect(res.rows[0].r).toBe("refused");
    }
  });

  it("stops honouring a revoked link", async () => {
    const { studio, entryId } = await seedEntry("admit-tok4");
    const grant = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    const revoked = await adminQuery(
      `select public.revoke_waitlist_preference_grant($1,$2,$3) as r`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(revoked.rows[0].r).toBe("revoked");

    const res = await adminQuery(`select public.redeem_waitlist_preference_grant($1,'both') as r`, [
      grant.rows[0].raw_token,
    ]);
    expect(res.rows[0].r).toBe("refused");
  });
});

describe("the confirmation rule keeps two timestamps meaningful", () => {
  it("moves only confirmed_at when the answer is unchanged, and both when it changes", async () => {
    const studio = await seedStudio("admit-conf");
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'C',$3,null,'weekdays')`,
      [studio.studioId, studio.userId, uniqueEmail("conf")],
    );
    const entryId = entry.rows[0].entry_id;
    const seeded = await adminQuery(
      `select stated_at from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );

    const same = await adminQuery(
      `select public.set_waitlist_entry_availability($1,$2,$3,'weekdays') as r`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(same.rows[0].r).toBe("confirmed");
    const held = await adminQuery(
      `select stated_at, confirmed_at > stated_at as refreshed
         from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(new Date(held.rows[0].stated_at).toISOString()).toBe(
      new Date(seeded.rows[0].stated_at).toISOString(),
    );
    expect(held.rows[0].refreshed).toBe(true);

    const changed = await adminQuery(
      `select public.set_waitlist_entry_availability($1,$2,$3,'both') as r`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(changed.rows[0].r).toBe("changed");
    const reseeded = await adminQuery(
      `select stated_at = confirmed_at as reseeded
         from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(reseeded.rows[0].reseeded).toBe(true);
  });

  it("refuses a member recording availability", async () => {
    const studio = await seedStudio("admit-conf-mem");
    const member = await seedMember(studio, "conf-plain");
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'C',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("confmem")],
    );
    const res = await adminQuery(
      `select public.set_waitlist_entry_availability($1,$2,$3,'weekdays') as r`,
      [studio.studioId, entry.rows[0].entry_id, member.userId],
    );
    expect(res.rows[0].r).toBe("not_owner");
  });
});

describe("the ordered claim", () => {
  it("claims in the order the caller supplied", async () => {
    const studio = await seedStudio("admit-claim");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const e = await adminQuery(
        `select * from public.create_practitioner_waitlist_entry($1,$2,$3,$4,null,null)`,
        [studio.studioId, studio.userId, `Person ${i}`, uniqueEmail(`claim${i}`)],
      );
      ids.push(e.rows[0].entry_id);
    }
    const order = [ids[2], ids[0]];
    const res = await adminQuery(
      `select oc.entry_id from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
      [studio.studioId, studio.userId, order],
    );
    expect(res.rows.map((r: { entry_id: string }) => r.entry_id)).toEqual(order);

    const untouched = await adminQuery(
      `select status from public.new_client_waitlist_entries where id = $1`,
      [ids[1]],
    );
    expect(untouched.rows[0].status).toBe("waiting");
  });

  it("shares ONE decision instant across every row it wins", async () => {
    const studio = await seedStudio("admit-instant");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const e = await adminQuery(
        `select * from public.create_practitioner_waitlist_entry($1,$2,$3,$4,null,null)`,
        [studio.studioId, studio.userId, `P${i}`, uniqueEmail(`inst${i}`)],
      );
      ids.push(e.rows[0].entry_id);
    }
    await adminQuery(
      `select 1 from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[])`,
      [studio.studioId, studio.userId, ids],
    );
    const stamps = await adminQuery(
      `select count(distinct claimed_at)::int as n from public.new_client_waitlist_entries where id = any($1::uuid[])`,
      [ids],
    );
    expect(stamps.rows[0].n).toBe(1);
  });

  it("lets a configured ceiling only tighten the bound", async () => {
    const studio = await seedStudio("admit-cap");
    await adminQuery(
      `select public.set_studio_waitlist_admission_policy($1,$2,$3::jsonb,1,2)`,
      [studio.studioId, studio.userId, JSON.stringify({ weights: {} })],
    );
    const res = await adminQuery(
      `select oc.result from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
      [studio.studioId, studio.userId, [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]],
    );
    expect(res.rows[0].result).toBe("exceeds_batch_max");
  });

  it("refuses a member", async () => {
    const studio = await seedStudio("admit-claim-mem");
    const member = await seedMember(studio, "claim-plain");
    const res = await adminQuery(
      `select oc.result from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
      [studio.studioId, member.userId, [crypto.randomUUID()]],
    );
    expect(res.rows[0].result).toBe("not_owner");
  });
});

describe("the ranked claim bounds EVERY element, not the first dimension", () => {
  async function seedCohort(label: string, n: number) {
    const studio = await seedStudio(label);
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const e = await adminQuery(
        `select * from public.create_practitioner_waitlist_entry($1,$2,$3,$4,null,null)`,
        [studio.studioId, studio.userId, `P${i}`, uniqueEmail(`${label}-${i}`)],
      );
      ids.push(e.rows[0].entry_id as string);
    }
    return { studio, ids };
  }
  const pad = (n: number) => Array.from({ length: n }, () => crypto.randomUUID());

  it("THE PREMISE: array_length sees the first dimension, unnest sees them all", async () => {
    const r = await adminQuery(
      `select array_length(a,1) as dim1, cardinality(a) as total,
              (select count(*)::int from unnest(a)) as unnested
         from (select array[array[gen_random_uuid(),gen_random_uuid()],
                            array[gen_random_uuid(),gen_random_uuid()]]::uuid[] as a) t`,
    );
    expect(Number(r.rows[0].dim1)).toBe(2);
    expect(Number(r.rows[0].total)).toBe(4);
    expect(Number(r.rows[0].unnested)).toBe(4);
  });

  it("accepts a flat batch of 1", async () => {
    const { studio, ids } = await seedCohort("rc-flat1", 1);
    const res = await adminQuery(
      `select oc.result, oc.entry_id from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
      [studio.studioId, studio.userId, ids],
    );
    expect(res.rows.map((r: { result: string }) => r.result)).toEqual(["claimed"]);
  });

  it("accepts a flat batch of exactly 100, and refuses 101", async () => {
    const { studio, ids } = await seedCohort("rc-flat100", 1);
    const hundred = [...ids, ...pad(99)];
    const ok = await adminQuery(
      `select oc.result, oc.entry_id from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
      [studio.studioId, studio.userId, hundred],
    );
    expect(ok.rows.map((r: { result: string }) => r.result)).toEqual(["claimed"]);
    expect(ok.rows[0].entry_id).toBe(ids[0]);

    const { studio: s2, ids: ids2 } = await seedCohort("rc-flat101", 1);
    const overflow = [...ids2, ...pad(100)];
    const bad = await adminQuery(
      `select oc.result from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
      [s2.studioId, s2.userId, overflow],
    );
    expect(bad.rows[0].result).toBe("invalid_count");
    const still = await adminQuery(
      `select status from public.new_client_waitlist_entries where id = $1`,
      [ids2[0]],
    );
    expect(still.rows[0].status, "a refused batch claims nobody").toBe("waiting");
  });

  it("refuses a 2 x 100 matrix and claims NOBODY", async () => {
    const { studio, ids } = await seedCohort("rc-matrix", 4);
    const rowA = [...ids.slice(0, 2), ...pad(98)];
    const rowB = [...ids.slice(2, 4), ...pad(98)];
    const res = await adminQuery(
      `select oc.result from public.claim_new_client_waitlist_entries_ordered($1,$2,array[$3::uuid[],$4::uuid[]]) oc`,
      [studio.studioId, studio.userId, rowA, rowB],
    );
    expect(res.rows[0].result).toBe("invalid_input");

    const rows = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_entries
        where id = any($1::uuid[]) and status <> 'waiting'`,
      [ids],
    );
    expect(rows.rows[0].n, "not one entry may be claimed out of a matrix").toBe(0);
  });

  it("refuses a SMALL matrix too — the shape is the defect, not the size", async () => {
    const { studio, ids } = await seedCohort("rc-matrix-small", 4);
    const res = await adminQuery(
      `select oc.result from public.claim_new_client_waitlist_entries_ordered($1,$2,
                array[array[$3::uuid,$4::uuid],array[$5::uuid,$6::uuid]]) oc`,
      [studio.studioId, studio.userId, ids[0], ids[1], ids[2], ids[3]],
    );
    expect(res.rows[0].result).toBe("invalid_input");
    const rows = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_entries
        where id = any($1::uuid[]) and status <> 'waiting'`,
      [ids],
    );
    expect(rows.rows[0].n).toBe(0);
  });

  it("keeps NULL and empty answering invalid_count, not the shape refusal", async () => {
    const studio = await seedStudio("rc-empty");
    for (const expr of ["null::uuid[]", "'{}'::uuid[]"]) {
      const res = await adminQuery(
        `select oc.result from public.claim_new_client_waitlist_entries_ordered($1,$2,${expr}) oc`,
        [studio.studioId, studio.userId],
      );
      expect(res.rows[0].result, `${expr} must still be invalid_count`).toBe("invalid_count");
    }
  });

  it("measures invite_batch_max against the element count", async () => {
    const { studio, ids } = await seedCohort("rc-cap", 3);
    await adminQuery(
      `select public.set_studio_waitlist_admission_policy($1,$2,$3::jsonb,1,2)`,
      [studio.studioId, studio.userId, JSON.stringify({ weights: {} })],
    );
    const res = await adminQuery(
      `select oc.result from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
      [studio.studioId, studio.userId, ids],
    );
    expect(res.rows[0].result).toBe("exceeds_batch_max");
    const m = await adminQuery(
      `select oc.result from public.claim_new_client_waitlist_entries_ordered($1,$2,
                array[array[$3::uuid],array[$4::uuid]]) oc`,
      [studio.studioId, studio.userId, ids[0], ids[1]],
    );
    expect(m.rows[0].result).toBe("invalid_input");
    const rows = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_entries
        where id = any($1::uuid[]) and status <> 'waiting'`,
      [ids],
    );
    expect(rows.rows[0].n).toBe(0);
  });

  it("still returns a valid flat batch in the caller's ranking order", async () => {
    const { studio, ids } = await seedCohort("rc-order", 3);
    const order = [ids[2], ids[0], ids[1]];
    const res = await adminQuery(
      `select oc.entry_id from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
      [studio.studioId, studio.userId, order],
    );
    expect(res.rows.map((r: { entry_id: string }) => r.entry_id)).toEqual(order);
  });

  it("still collapses a duplicated id to ONE claim", async () => {
    const { studio, ids } = await seedCohort("rc-dup", 1);
    const res = await adminQuery(
      `select oc.entry_id from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
      [studio.studioId, studio.userId, [ids[0], ids[0]]],
    );
    expect(res.rows.map((r: { entry_id: string }) => r.entry_id)).toEqual([ids[0]]);
  });
});

describe("the operator path obeys the terminal rule too", () => {
  async function seedEntry(label: string) {
    const studio = await seedStudio(label);
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail(label)],
    );
    return { studio, entryId: entry.rows[0].entry_id as string };
  }

  async function advance(
    studio: { studioId: string; userId: string },
    entryId: string,
    status: "claimed" | "invited" | "expired" | "released" | "converted",
  ) {
    await adminQuery(
      `update public.new_client_waitlist_entries
          set status = 'claimed', claimed_at = now(),
              claimed_by_practitioner_id = (select id from public.practitioners
                                             where studio_id = $2 and user_id = $3 limit 1)
        where id = $1`,
      [entryId, studio.studioId, studio.userId],
    );
    if (status === "claimed") return;
    if (status === "released") {
      await adminQuery(
        `update public.new_client_waitlist_entries
            set status = 'released', released_at = now() where id = $1`,
        [entryId],
      );
      return;
    }
    await adminQuery(
      `update public.new_client_waitlist_entries
          set status = 'invited', invited_at = now() where id = $1`,
      [entryId],
    );
    if (status === "invited") return;
    if (status === "expired") {
      await adminQuery(
        `update public.new_client_waitlist_entries
            set status = 'expired', expired_at = now() where id = $1`,
        [entryId],
      );
      return;
    }
    const client = await adminQuery(
      `insert into public.clients (studio_id, name) values ($1,'Converted prospect') returning id`,
      [studio.studioId],
    );
    await adminQuery(
      `update public.new_client_waitlist_entries
          set status = 'converted', converted_at = now(), converted_client_id = $2
        where id = $1`,
      [entryId, client.rows[0].id],
    );
  }

  const SET = `select public.set_waitlist_entry_availability($1,$2,$3,$4) as r`;

  it("a WAITING entry still states, confirms and changes", async () => {
    const { studio, entryId } = await seedEntry("avail-waiting");
    const stated = await adminQuery(SET, [studio.studioId, entryId, studio.userId, "weekdays"]);
    expect(stated.rows[0].r).toBe("stated");
    const confirmed = await adminQuery(SET, [studio.studioId, entryId, studio.userId, "weekdays"]);
    expect(confirmed.rows[0].r).toBe("confirmed");
    const changed = await adminQuery(SET, [studio.studioId, entryId, studio.userId, "weekends"]);
    expect(changed.rows[0].r).toBe("changed");
  });

  it("CLAIMED, INVITED, EXPIRED and RELEASED are all still allowed", async () => {
    for (const status of ["claimed", "invited", "expired", "released"] as const) {
      const { studio, entryId } = await seedEntry(`avail-${status}`);
      await advance(studio, entryId, status);
      const reached = await adminQuery(
        `select status from public.new_client_waitlist_entries where id = $1`,
        [entryId],
      );
      expect(reached.rows[0].status, `the fixture must genuinely be ${status}`).toBe(status);

      const res = await adminQuery(SET, [studio.studioId, entryId, studio.userId, "both"]);
      expect(res.rows[0].r, `${status} is still on the list`).toBe("stated");
    }
  });

  it("REMOVED and CONVERTED are refused, and the stored answer is byte-identical", async () => {
    for (const status of ["removed", "converted"] as const) {
      const { studio, entryId } = await seedEntry(`avail-terminal-${status}`);
      await adminQuery(SET, [studio.studioId, entryId, studio.userId, "weekdays"]);
      const before = await adminQuery(
        `select preference, stated_at, confirmed_at, source, recorded_by_practitioner_id
           from public.new_client_waitlist_entry_preferences where entry_id = $1`,
        [entryId],
      );

      if (status === "removed") {
        const r = await adminQuery(
          `select public.remove_new_client_waitlist_entry($1,$2,$3) as r`,
          [studio.studioId, entryId, studio.userId],
        );
        expect(r.rows[0].r).toBe("removed");
      } else {
        await advance(studio, entryId, "converted");
      }

      const res = await adminQuery(SET, [studio.studioId, entryId, studio.userId, "weekends"]);
      expect(res.rows[0].r, `${status} must not accept an availability write`).toBe("entry_closed");

      const after = await adminQuery(
        `select preference, stated_at, confirmed_at, source, recorded_by_practitioner_id
           from public.new_client_waitlist_entry_preferences where entry_id = $1`,
        [entryId],
      );
      expect(after.rows[0], "not one column may move").toEqual(before.rows[0]);
    }
  });

  it("creates NO preference row when the entry is already closed", async () => {
    const { studio, entryId } = await seedEntry("avail-terminal-insert");
    await adminQuery(`select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, [
      studio.studioId,
      entryId,
      studio.userId,
    ]);
    const res = await adminQuery(SET, [studio.studioId, entryId, studio.userId, "both"]);
    expect(res.rows[0].r).toBe("entry_closed");
    const rows = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(rows.rows[0].n).toBe(0);
  });

  it("a stale setter that waited behind the removal is refused once it gets the lock", async () => {
    const { studio, entryId } = await seedEntry("avail-race");
    await adminQuery(SET, [studio.studioId, entryId, studio.userId, "weekdays"]);
    const before = await adminQuery(
      `select preference, stated_at, confirmed_at from public.new_client_waitlist_entry_preferences
        where entry_id = $1`,
      [entryId],
    );

    const remover = new Client({ connectionString: resolveLocalDbUrl() });
    const setter = new Client({ connectionString: resolveLocalDbUrl() });
    await remover.connect();
    await setter.connect();
    try {
      const setterPid = (await setter.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;

      await remover.query("begin");
      const removed = await remover.query(
        `select public.remove_new_client_waitlist_entry($1,$2,$3) as r`,
        [studio.studioId, entryId, studio.userId],
      );
      expect(removed.rows[0].r).toBe("removed");

      const pending = setter
        .query(SET, [studio.studioId, entryId, studio.userId, "weekends"])
        .then((r) => ({ ok: true as const, v: r.rows[0].r as string }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      const waiting = await waitUntilBlocked(setterPid);
      expect(waiting, "the setter must be blocked on the entry lock").not.toBeNull();

      await remover.query("commit");

      const result = await pending;
      expect(result.ok).toBe(true);
      expect(result.ok && result.v, "the post-lock read must see the committed removal")
        .toBe("entry_closed");

      const after = await adminQuery(
        `select preference, stated_at, confirmed_at from public.new_client_waitlist_entry_preferences
          where entry_id = $1`,
        [entryId],
      );
      expect(after.rows[0], "the race must move nothing").toEqual(before.rows[0]);
    } finally {
      await remover.end();
      await setter.end();
    }
  });

  it("a cross-studio entry still fails closed as entry_not_found", async () => {
    const mine = await seedEntry("avail-cross-mine");
    const theirs = await seedEntry("avail-cross-theirs");
    const res = await adminQuery(SET, [
      mine.studio.studioId,
      theirs.entryId,
      mine.studio.userId,
      "both",
    ]);
    expect(res.rows[0].r).toBe("entry_not_found");

    await adminQuery(`select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, [
      theirs.studio.studioId,
      theirs.entryId,
      theirs.studio.userId,
    ]);
    const res2 = await adminQuery(SET, [
      mine.studio.studioId,
      theirs.entryId,
      mine.studio.userId,
      "both",
    ]);
    expect(res2.rows[0].r, "a cross-tenant id must never reveal a lifecycle state").toBe(
      "entry_not_found",
    );
  });
});

describe("an expired preference link does not strand the entry", () => {
  async function seedWithGrant(label: string) {
    const studio = await seedStudio(label);
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail(label)],
    );
    const entryId = entry.rows[0].entry_id as string;
    const grant = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(grant.rows[0].result).toBe("issued");
    return { studio, entryId, token: grant.rows[0].raw_token as string };
  }

  async function expire(entryId: string): Promise<void> {
    await adminQuery(
      `update public.new_client_waitlist_preference_grants
          set issued_at  = now() - interval '25 hours',
              expires_at = now() - interval '1 hour'
        where entry_id = $1 and redeemed_at is null and revoked_at is null`,
      [entryId],
    );
  }

  it("refuses to redeem an expired link", async () => {
    const { entryId, token } = await seedWithGrant("expired-redeem");
    await expire(entryId);
    const res = await adminQuery(`select public.redeem_waitlist_preference_grant($1,'both') as r`, [token]);
    expect(res.rows[0].r).toBe("refused");
  });

  it("issues a replacement after expiry, with no separate revoke step", async () => {
    const { studio, entryId } = await seedWithGrant("expired-reissue");
    await expire(entryId);

    const again = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(again.rows[0].result).toBe("issued");
    expect(again.rows[0].raw_token).toMatch(/^[a-f0-9]{64}$/);
  });

  it("retires the expired grant rather than leaving two unresolved rows", async () => {
    const { studio, entryId } = await seedWithGrant("expired-retire");
    await expire(entryId);
    await adminQuery(`select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`, [
      studio.studioId, entryId, studio.userId,
    ]);
    const rows = await adminQuery(
      `select count(*) filter (where revoked_at is not null)::int as retired,
              count(*) filter (where redeemed_at is null and revoked_at is null)::int as live
         from public.new_client_waitlist_preference_grants where entry_id = $1`,
      [entryId],
    );
    expect(rows.rows[0]).toEqual({ retired: 1, live: 1 });
  });

  it("allows a replacement once the grant has been REDEEMED", async () => {
    const { studio, entryId, token } = await seedWithGrant("expired-after-redeem");
    const used = await adminQuery(`select public.redeem_waitlist_preference_grant($1,'both') as r`, [token]);
    expect(used.rows[0].r).toBe("accepted");
    const again = await adminQuery(
      `select gi.result from public.issue_waitlist_preference_grant($1,$2,$3,24) gi`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(again.rows[0].result).toBe("issued");
  });

  it("allows a replacement once the grant has been REVOKED", async () => {
    const { studio, entryId } = await seedWithGrant("expired-after-revoke");
    await adminQuery(`select public.revoke_waitlist_preference_grant($1,$2,$3) as r`, [
      studio.studioId, entryId, studio.userId,
    ]);
    const again = await adminQuery(
      `select gi.result from public.issue_waitlist_preference_grant($1,$2,$3,24) gi`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(again.rows[0].result).toBe("issued");
  });

  it("two concurrent replacement issuers yield at most ONE new live grant", async () => {
    const { studio, entryId } = await seedWithGrant("expired-concurrent");
    await expire(entryId);

    const both = await Promise.allSettled([
      adminQuery(`select gi.result from public.issue_waitlist_preference_grant($1,$2,$3,24) gi`,
        [studio.studioId, entryId, studio.userId]),
      adminQuery(`select gi.result from public.issue_waitlist_preference_grant($1,$2,$3,24) gi`,
        [studio.studioId, entryId, studio.userId]),
    ]);

    for (const r of both) {
      expect(r.status, "a concurrent issuer raised instead of returning a code").toBe("fulfilled");
    }
    const results = both
      .map((r) => (r.status === "fulfilled" ? (r.value.rows[0].result as string) : "RAISED"))
      .sort();
    expect(results.filter((r) => r === "issued")).toHaveLength(1);
    expect(results.filter((r) => r === "grant_already_live")).toHaveLength(1);

    const live = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_preference_grants
        where entry_id = $1 and redeemed_at is null and revoked_at is null`,
      [entryId],
    );
    expect(live.rows[0].n).toBe(1);
  });

  it("still refuses a SECOND live link while one is genuinely live", async () => {
    const { studio, entryId } = await seedWithGrant("expired-still-guarded");
    const second = await adminQuery(
      `select gi.result from public.issue_waitlist_preference_grant($1,$2,$3,24) gi`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(second.rows[0].result).toBe("grant_already_live");
  });
});

describe("creating the FIRST preference row is serialised", () => {
  async function seedEntry(label: string) {
    const studio = await seedStudio(label);
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail(label)],
    );
    return { studio, entryId: entry.rows[0].entry_id as string };
  }

  async function connect(): Promise<{ client: Client; pid: number }> {
    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    const pid = (await client.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
    return { client, pid };
  }

  it("two operators cannot both create it: the second BLOCKS, then returns a code", async () => {
    const { studio, entryId } = await seedEntry("race-op-op");
    const a = await connect();
    const b = await connect();
    try {
      await a.client.query("begin");
      await b.client.query("begin");

      const first = await a.client.query(
        `select public.set_waitlist_entry_availability($1,$2,$3,'weekdays') as r`,
        [studio.studioId, entryId, studio.userId],
      );
      expect(first.rows[0].r).toBe("stated");

      const second = b.client
        .query(`select public.set_waitlist_entry_availability($1,$2,$3,'weekends') as r`, [
          studio.studioId, entryId, studio.userId,
        ])
        .then((r) => ({ ok: true as const, v: r.rows[0].r as string }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      const waiting = await waitUntilBlocked(b.pid);
      expect(waiting, "the second operator must block on the entry lock").not.toBeNull();

      await a.client.query("commit");
      const result = await second;
      await b.client.query("commit");

      expect(
        result.ok,
        `the loser raised ${"code" in result ? result.code : ""} instead of returning a code`,
      ).toBe(true);
      expect(result.ok && result.v).toBe("changed");
    } finally {
      await a.client.end();
      await b.client.end();
    }
  });

  it("two prospects redeeming the same link cannot both create it", async () => {
    const { studio, entryId } = await seedEntry("race-prospect-prospect");
    const grant = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    const token = grant.rows[0].raw_token as string;

    const both = await Promise.allSettled([
      adminQuery(`select public.redeem_waitlist_preference_grant($1,'weekdays') as r`, [token]),
      adminQuery(`select public.redeem_waitlist_preference_grant($1,'weekends') as r`, [token]),
    ]);
    for (const r of both) {
      expect(r.status, "a concurrent redeemer raised instead of returning a code").toBe("fulfilled");
    }
    const results = both
      .map((r) => (r.status === "fulfilled" ? (r.value.rows[0].r as string) : "RAISED"))
      .sort();
    expect(results).toEqual(["accepted", "refused"]);

    const rows = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(rows.rows[0].n).toBe(1);
  });

  it("an operator and a redeeming prospect cannot both create it", async () => {
    const { studio, entryId } = await seedEntry("race-op-prospect");
    const grant = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    const a = await connect();
    const b = await connect();
    try {
      await a.client.query("begin");
      await b.client.query("begin");
      await a.client.query(
        `select public.set_waitlist_entry_availability($1,$2,$3,'weekdays') as r`,
        [studio.studioId, entryId, studio.userId],
      );

      const prospect = b.client
        .query(`select public.redeem_waitlist_preference_grant($1,'weekends') as r`, [
          grant.rows[0].raw_token,
        ])
        .then((r) => ({ ok: true as const, v: r.rows[0].r as string }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      const waiting = await waitUntilBlocked(b.pid);
      expect(waiting, "the prospect must block on the same entry lock").not.toBeNull();

      await a.client.query("commit");
      const result = await prospect;
      await b.client.query("commit");

      expect(result.ok, `the prospect raised ${"code" in result ? result.code : ""}`).toBe(true);
      expect(result.ok && result.v).toBe("accepted");

      const final = await adminQuery(
        `select preference, source from public.new_client_waitlist_entry_preferences where entry_id = $1`,
        [entryId],
      );
      expect(final.rows).toHaveLength(1);
      expect(final.rows[0]).toEqual({ preference: "weekends", source: "prospect_link" });
    } finally {
      await a.client.end();
      await b.client.end();
    }
  });
});

describe("the redemption clock is read AFTER the locks", () => {
  async function seedGranted(label: string) {
    const studio = await seedStudio(label);
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail(label)],
    );
    const entryId = entry.rows[0].entry_id as string;
    const grant = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    return { studio, entryId, token: grant.rows[0].raw_token as string };
  }

  async function connect(): Promise<{ client: Client; pid: number }> {
    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    const pid = (await client.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
    return { client, pid };
  }

  it("refuses a grant that expires WHILE the redemption waits for the lock", async () => {
    const { studio, entryId, token } = await seedGranted("clock-expire-wait");
    const holder = await connect();
    const redeemer = await connect();
    try {
      await holder.client.query("begin");
      await holder.client.query(
        `select 1 from public.new_client_waitlist_entries where id = $1 for update`,
        [entryId],
      );

      const pending = redeemer.client
        .query(`select public.redeem_waitlist_preference_grant($1,'weekends') as r`, [token])
        .then((r) => ({ ok: true as const, v: r.rows[0].r as string }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      const waiting = await waitUntilBlocked(redeemer.pid);
      expect(waiting, "the redemption must be blocked on the entry lock").not.toBeNull();

      await new Promise((r) => setTimeout(r, 2_500));

      await adminQuery(
        `update public.new_client_waitlist_preference_grants
            set issued_at  = now() - interval '25 hours',
                expires_at = now() - interval '1 second'
          where entry_id = $1 and redeemed_at is null and revoked_at is null`,
        [entryId],
      );
      await holder.client.query("commit");

      const result = await pending;
      expect(result.ok).toBe(true);
      expect(result.ok && result.v).toBe("refused");

      const rows = await adminQuery(
        `select count(*)::int as n from public.new_client_waitlist_entry_preferences where entry_id = $1`,
        [entryId],
      );
      expect(rows.rows[0].n, "an expired redemption must write no preference").toBe(0);

      const stamped = await adminQuery(
        `select count(*)::int as n from public.new_client_waitlist_preference_grants
          where entry_id = $1 and redeemed_at is not null`,
        [entryId],
      );
      expect(stamped.rows[0].n, "an expired grant must not be stamped redeemed").toBe(0);
      void studio;
    } finally {
      await holder.client.end();
      await redeemer.client.end();
    }
  });

  it("still redeems a grant that is STILL live once the lock is acquired", async () => {
    const { entryId, token } = await seedGranted("clock-still-live");
    const holder = await connect();
    const redeemer = await connect();
    try {
      await holder.client.query("begin");
      await holder.client.query(
        `select 1 from public.new_client_waitlist_entries where id = $1 for update`,
        [entryId],
      );
      const pending = redeemer.client
        .query(`select public.redeem_waitlist_preference_grant($1,'weekends') as r`, [token])
        .then((r) => r.rows[0].r as string);
      expect(await waitUntilBlocked(redeemer.pid)).not.toBeNull();
      await holder.client.query("commit");
      expect(await pending).toBe("accepted");
    } finally {
      await holder.client.end();
      await redeemer.client.end();
    }
  });
});

describe("a terminal entry kills its outstanding preference link", () => {
  async function seedGranted(label: string) {
    const studio = await seedStudio(label);
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail(label)],
    );
    const entryId = entry.rows[0].entry_id as string;
    const grant = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(grant.rows[0].result).toBe("issued");
    return { studio, entryId, token: grant.rows[0].raw_token as string };
  }

  it("refuses a link issued BEFORE the entry was removed", async () => {
    const { studio, entryId, token } = await seedGranted("admit-removed-1");

    const removed = await adminQuery(
      `select public.remove_new_client_waitlist_entry($1,$2,$3) as r`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(removed.rows[0].r).toBe("removed");

    const live = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_preference_grants
        where entry_id = $1 and redeemed_at is null and revoked_at is null
          and expires_at > now()`,
      [entryId],
    );
    expect(live.rows[0].n, "the grant is still live by its own columns").toBe(1);

    const res = await adminQuery(`select public.redeem_waitlist_preference_grant($1,'weekends') as r`, [
      token,
    ]);
    expect(res.rows[0].r).toBe("refused");

    const pref = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(pref.rows[0].n, "a removed prospect must gain no preference").toBe(0);

    const stamped = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_preference_grants
        where entry_id = $1 and redeemed_at is not null`,
      [entryId],
    );
    expect(stamped.rows[0].n, "a refused redemption must not stamp the grant").toBe(0);
  });

  it("cannot OVERWRITE an existing preference after removal either", async () => {
    const { studio, entryId, token } = await seedGranted("admit-removed-2");
    await adminQuery(
      `select public.set_waitlist_entry_availability($1,$2,$3,'weekdays') as r`,
      [studio.studioId, entryId, studio.userId],
    );
    const before = await adminQuery(
      `select preference, stated_at, confirmed_at, source
         from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(before.rows[0].preference).toBe("weekdays");

    await adminQuery(`select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, [
      studio.studioId,
      entryId,
      studio.userId,
    ]);

    const res = await adminQuery(`select public.redeem_waitlist_preference_grant($1,'weekends') as r`, [
      token,
    ]);
    expect(res.rows[0].r).toBe("refused");

    const after = await adminQuery(
      `select preference, stated_at, confirmed_at, source
         from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(after.rows[0], "the stored answer must be byte-identical").toEqual(before.rows[0]);
  });

  it("refuses a CONVERTED entry too — the other state with no way out", async () => {
    const { studio, entryId, token } = await seedGranted("admit-converted");
    const client = await adminQuery(
      `insert into public.clients (studio_id, name) values ($1,'Converted prospect') returning id`,
      [studio.studioId],
    );
    await adminQuery(
      `update public.new_client_waitlist_entries
          set status = 'claimed', claimed_at = now(),
              claimed_by_practitioner_id = (select id from public.practitioners
                                             where studio_id = $2 and user_id = $3 limit 1)
        where id = $1`,
      [entryId, studio.studioId, studio.userId],
    );
    await adminQuery(
      `update public.new_client_waitlist_entries
          set status = 'invited', invited_at = now() where id = $1`,
      [entryId],
    );
    await adminQuery(
      `update public.new_client_waitlist_entries
          set status = 'converted', converted_at = now(), converted_client_id = $2
        where id = $1`,
      [entryId, client.rows[0].id],
    );
    const reached = await adminQuery(
      `select status from public.new_client_waitlist_entries where id = $1`,
      [entryId],
    );
    expect(reached.rows[0].status, "the fixture must genuinely be converted").toBe("converted");

    const res = await adminQuery(`select public.redeem_waitlist_preference_grant($1,'weekends') as r`, [
      token,
    ]);
    expect(res.rows[0].r).toBe("refused");

    const pref = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(pref.rows[0].n).toBe(0);
  });

  it("still accepts a link on an entry that is merely CLAIMED or INVITED", async () => {
    for (const [label, status] of [
      ["admit-claimed", "claimed"],
      ["admit-invited", "invited"],
    ] as const) {
      const { studio, entryId, token } = await seedGranted(label);
      await adminQuery(
        `update public.new_client_waitlist_entries
            set status = 'claimed', claimed_at = now(),
                claimed_by_practitioner_id = (select id from public.practitioners
                                               where studio_id = $2 and user_id = $3 limit 1)
          where id = $1`,
        [entryId, studio.studioId, studio.userId],
      );
      if (status === "invited") {
        await adminQuery(
          `update public.new_client_waitlist_entries
              set status = 'invited', invited_at = now() where id = $1`,
          [entryId],
        );
      }
      const reached = await adminQuery(
        `select status from public.new_client_waitlist_entries where id = $1`,
        [entryId],
      );
      expect(reached.rows[0].status, `the fixture must genuinely be ${status}`).toBe(status);

      const res = await adminQuery(
        `select public.redeem_waitlist_preference_grant($1,'weekends') as r`,
        [token],
      );
      expect(res.rows[0].r, `a ${status} entry is still on the list`).toBe("accepted");
    }
  });

  it("still accepts the ordinary WAITING redemption", async () => {
    const { entryId, token } = await seedGranted("admit-eligible");
    const res = await adminQuery(`select public.redeem_waitlist_preference_grant($1,'both') as r`, [
      token,
    ]);
    expect(res.rows[0].r).toBe("accepted");
    const pref = await adminQuery(
      `select preference, source from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(pref.rows[0]).toEqual({ preference: "both", source: "prospect_link" });
  });
});

describe("a terminal entry is never issued a preference link either", () => {
  async function seedEntry(label: string) {
    const studio = await seedStudio(label);
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail(label)],
    );
    return { studio, entryId: entry.rows[0].entry_id as string };
  }

  async function advance(
    studio: { studioId: string; userId: string },
    entryId: string,
    status: "claimed" | "invited" | "expired" | "released" | "converted",
  ) {
    await adminQuery(
      `update public.new_client_waitlist_entries
          set status = 'claimed', claimed_at = now(),
              claimed_by_practitioner_id = (select id from public.practitioners
                                             where studio_id = $2 and user_id = $3 limit 1)
        where id = $1`,
      [entryId, studio.studioId, studio.userId],
    );
    if (status === "claimed") return;
    if (status === "released") {
      await adminQuery(
        `update public.new_client_waitlist_entries
            set status = 'released', released_at = now() where id = $1`,
        [entryId],
      );
      return;
    }
    await adminQuery(
      `update public.new_client_waitlist_entries
          set status = 'invited', invited_at = now() where id = $1`,
      [entryId],
    );
    if (status === "invited") return;
    if (status === "expired") {
      await adminQuery(
        `update public.new_client_waitlist_entries
            set status = 'expired', expired_at = now() where id = $1`,
        [entryId],
      );
      return;
    }
    const client = await adminQuery(
      `insert into public.clients (studio_id, name) values ($1,'Converted prospect') returning id`,
      [studio.studioId],
    );
    await adminQuery(
      `update public.new_client_waitlist_entries
          set status = 'converted', converted_at = now(), converted_client_id = $2
        where id = $1`,
      [entryId, client.rows[0].id],
    );
  }

  it("still issues for a WAITING entry", async () => {
    const { studio, entryId } = await seedEntry("issue-waiting");
    const res = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(res.rows[0].result).toBe("issued");
    expect(res.rows[0].raw_token).toMatch(/^[a-f0-9]{64}$/);
  });

  it("still issues for CLAIMED, INVITED, EXPIRED and RELEASED", async () => {
    for (const status of ["claimed", "invited", "expired", "released"] as const) {
      const { studio, entryId } = await seedEntry(`issue-${status}`);
      await advance(studio, entryId, status);
      const reached = await adminQuery(
        `select status from public.new_client_waitlist_entries where id = $1`,
        [entryId],
      );
      expect(reached.rows[0].status, `the fixture must genuinely be ${status}`).toBe(status);

      const res = await adminQuery(
        `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
        [studio.studioId, entryId, studio.userId],
      );
      expect(res.rows[0].result, `${status} is still on the list`).toBe("issued");
      expect(res.rows[0].raw_token).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it("refuses REMOVED and CONVERTED with no row and no token", async () => {
    for (const status of ["removed", "converted"] as const) {
      const { studio, entryId } = await seedEntry(`issue-terminal-${status}`);
      if (status === "removed") {
        const r = await adminQuery(
          `select public.remove_new_client_waitlist_entry($1,$2,$3) as r`,
          [studio.studioId, entryId, studio.userId],
        );
        expect(r.rows[0].r).toBe("removed");
      } else {
        await advance(studio, entryId, "converted");
      }

      const res = await adminQuery(
        `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
        [studio.studioId, entryId, studio.userId],
      );
      expect(res.rows[0].result, `${status} must not be issued a link`).toBe("entry_closed");
      expect(res.rows[0].raw_token, "no raw token may be returned").toBeNull();
      expect(res.rows[0].expires_at, "no window may be returned").toBeNull();

      const rows = await adminQuery(
        `select count(*)::int as n from public.new_client_waitlist_preference_grants
          where entry_id = $1`,
        [entryId],
      );
      expect(rows.rows[0].n, "a refusal must write no grant row at all").toBe(0);
    }
  });

  it("a refusal consumes no part of the one-live-grant slot", async () => {
    const { studio, entryId } = await seedEntry("issue-slot-intact");
    await adminQuery(`select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, [
      studio.studioId,
      entryId,
      studio.userId,
    ]);
    for (let i = 0; i < 3; i++) {
      const res = await adminQuery(
        `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
        [studio.studioId, entryId, studio.userId],
      );
      expect(res.rows[0].result).toBe("entry_closed");
    }
    const rows = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_preference_grants
        where entry_id = $1`,
      [entryId],
    );
    expect(rows.rows[0].n).toBe(0);
  });

  it("the lifecycle is decided BEFORE grant liveness, so a dead seat is not the reason", async () => {
    const { studio, entryId } = await seedEntry("issue-closed-before-slot");
    const first = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(first.rows[0].result).toBe("issued");
    await adminQuery(`select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, [
      studio.studioId,
      entryId,
      studio.userId,
    ]);

    const res = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(res.rows[0].result).toBe("entry_closed");

    const redeemed = await adminQuery(
      `select public.redeem_waitlist_preference_grant($1,'both') as r`,
      [first.rows[0].raw_token],
    );
    expect(redeemed.rows[0].r).toBe("refused");
  });

  it("removal racing issuance yields ONE legal outcome, never a usable link", async () => {
    const { studio, entryId } = await seedEntry("issue-race-remove");
    const remover = new Client({ connectionString: resolveLocalDbUrl() });
    const issuer = new Client({ connectionString: resolveLocalDbUrl() });
    await remover.connect();
    await issuer.connect();
    try {
      const issuerPid = (await issuer.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;

      await remover.query("begin");
      const removed = await remover.query(
        `select public.remove_new_client_waitlist_entry($1,$2,$3) as r`,
        [studio.studioId, entryId, studio.userId],
      );
      expect(removed.rows[0].r).toBe("removed");

      const pending = issuer
        .query(`select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`, [
          studio.studioId,
          entryId,
          studio.userId,
        ])
        .then((r) => ({ ok: true as const, row: r.rows[0] }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      const waiting = await waitUntilBlocked(issuerPid);
      expect(waiting, "the issuer must be blocked on the entry lock").not.toBeNull();

      await remover.query("commit");

      const result = await pending;
      expect(result.ok).toBe(true);
      expect(result.ok && result.row.result, "the post-lock read must see the committed removal")
        .toBe("entry_closed");
      expect(result.ok && result.row.raw_token).toBeNull();

      const rows = await adminQuery(
        `select count(*)::int as n from public.new_client_waitlist_preference_grants
          where entry_id = $1`,
        [entryId],
      );
      expect(rows.rows[0].n, "the race must leave no grant behind").toBe(0);
    } finally {
      await remover.end();
      await issuer.end();
    }
  });

  it("the OTHER order also ends with no usable link", async () => {
    const { studio, entryId } = await seedEntry("issue-race-other-order");
    const issued = await adminQuery(
      `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
      [studio.studioId, entryId, studio.userId],
    );
    expect(issued.rows[0].result).toBe("issued");
    await adminQuery(`select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, [
      studio.studioId,
      entryId,
      studio.userId,
    ]);
    const res = await adminQuery(`select public.redeem_waitlist_preference_grant($1,'both') as r`, [
      issued.rows[0].raw_token,
    ]);
    expect(res.rows[0].r).toBe("refused");
  });
});

describe("the grant's issuance instant is the post-lock mint, not transaction start", () => {
  it("does not leak the transaction-start clock into issuance", async () => {
    const studio = await seedStudio("grant-issued-at");
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("grant-issued-at")],
    );
    const entryId = entry.rows[0].entry_id as string;

    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    try {
      await client.query("begin");
      const started = await client.query(`select now() as tx_start`);
      const txStart = started.rows[0].tx_start as Date;
      await new Promise((r) => setTimeout(r, 2_000));

      const issued = await client.query(
        `select * from public.issue_waitlist_preference_grant($1,$2,$3,24)`,
        [studio.studioId, entryId, studio.userId],
      );
      expect(issued.rows[0].result).toBe("issued");

      const row = await client.query(
        `select issued_at,
                extract(epoch from (expires_at - issued_at))    as ttl_seconds,
                extract(epoch from (issued_at - $2::timestamptz)) as after_tx_start
           from public.new_client_waitlist_preference_grants
          where entry_id = $1`,
        [entryId, txStart],
      );
      await client.query("commit");

      expect(Number(row.rows[0].ttl_seconds), "expires_at - issued_at must be the requested TTL")
        .toBe(24 * 3_600);

      expect(
        Number(row.rows[0].after_tx_start),
        "issued_at must be the post-lock mint, not transaction start",
      ).toBeGreaterThan(1.5);
      expect(row.rows[0].issued_at.getTime()).toBeGreaterThan(txStart.getTime());
    } finally {
      await client.end();
    }
  });

  it("leaves the TTL bounds themselves unchanged", async () => {
    const studio = await seedStudio("grant-ttl-bounds");
    const mk = async (label: string) => {
      const e = await adminQuery(
        `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
        [studio.studioId, studio.userId, uniqueEmail(label)],
      );
      return e.rows[0].entry_id as string;
    };
    for (const [label, ttl] of [["ttl-1", 1], ["ttl-168", 168]] as const) {
      const entryId = await mk(label);
      const issued = await adminQuery(
        `select * from public.issue_waitlist_preference_grant($1,$2,$3,$4)`,
        [studio.studioId, entryId, studio.userId, ttl],
      );
      expect(issued.rows[0].result).toBe("issued");
      const row = await adminQuery(
        `select extract(epoch from (expires_at - issued_at)) as ttl_seconds
           from public.new_client_waitlist_preference_grants where entry_id = $1`,
        [entryId],
      );
      expect(Number(row.rows[0].ttl_seconds)).toBe(ttl * 3_600);
    }
  });
});

describe("a practitioner-created entry joins at the DECISION clock, not transaction start", () => {
  it("is stamped after a prospect who joined while it waited on the lock", async () => {
    const studio = await seedStudio("joined-at-decision");
    const other = await seedStudio("joined-at-comparison");

    const holder = new Client({ connectionString: resolveLocalDbUrl() });
    const creator = new Client({ connectionString: resolveLocalDbUrl() });
    await holder.connect();
    await creator.connect();
    try {
      await holder.query("begin");
      await holder.query(`select 1 from public.studios where id = $1 for update`, [
        studio.studioId,
      ]);

      await creator.query("begin");
      const txStart = (
        await creator.query(
          `select to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS.USOF') as t`,
        )
      ).rows[0].t as string;
      const creatorPid = (await creator.query(`select pg_backend_pid() as pid`)).rows[0]
        .pid as number;

      const creating = creator
        .query(`select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`, [
          studio.studioId,
          studio.userId,
          uniqueEmail("joined-at-decision"),
        ])
        .then((r) => r.rows[0].entry_id as string);

      expect(
        await waitUntilBlocked(creatorPid),
        "the creating command must actually park on the studio lock",
      ).not.toBeNull();

      const comparison = await adminQuery(
        `select * from public.create_practitioner_waitlist_entry($1,$2,'Q',$3,null,null)`,
        [other.studioId, other.userId, uniqueEmail("joined-at-comparison")],
      );
      expect(comparison.rows[0].result).toBe("created");
      const comparisonId = comparison.rows[0].entry_id as string;

      await holder.query("rollback");
      const entryId = await creating;
      await creator.query("commit");

      const verdict = await adminQuery(
        `select e.joined_at > c.joined_at        as after_comparison,
                e.joined_at > $3::timestamptz    as after_tx_start,
                extract(epoch from (e.joined_at - c.joined_at))     as vs_comparison,
                extract(epoch from (e.joined_at - $3::timestamptz)) as vs_tx_start
           from public.new_client_waitlist_entries e
           join public.new_client_waitlist_entries c on c.id = $2
          where e.id = $1`,
        [entryId, comparisonId, txStart],
      );

      expect(
        verdict.rows[0].after_comparison,
        `a practitioner entry created AFTER a prospect joined must not sort before them (delta ${verdict.rows[0].vs_comparison}s)`,
      ).toBe(true);

      expect(
        verdict.rows[0].after_tx_start,
        `joined_at must be the post-lock decision clock, not transaction start (delta ${verdict.rows[0].vs_tx_start}s)`,
      ).toBe(true);
    } finally {
      await holder.query("rollback").catch(() => undefined);
      await creator.query("rollback").catch(() => undefined);
      await holder.end();
      await creator.end();
    }
  });

  it("a JS millisecond cannot tell two PostgreSQL instants apart", async () => {
    const probe = await adminQuery(
      `select a, b,
              a = b                                              as pg_equal,
              to_char(a, 'YYYY-MM-DD"T"HH24:MI:SS.USOF')         as a_us,
              to_char(b, 'YYYY-MM-DD"T"HH24:MI:SS.USOF')         as b_us
         from (select timestamptz '2026-01-01 12:00:00.123100+00' as a,
                      timestamptz '2026-01-01 12:00:00.123900+00' as b) s`,
    );
    const row = probe.rows[0];

    expect(row.pg_equal, "PostgreSQL must distinguish 123100us from 123900us").toBe(false);
    expect(row.a_us).not.toBe(row.b_us);

    expect(
      (row.a as Date).getTime(),
      "the JS millisecond collapse this test exists to document",
    ).toBe((row.b as Date).getTime());
  });

  it("gives the entry and its preference row the SAME instant, at database precision", async () => {
    const studio = await seedStudio("joined-at-single-clock");
    const created = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,'weekdays')`,
      [studio.studioId, studio.userId, uniqueEmail("joined-at-single-clock")],
    );
    expect(created.rows[0].result).toBe("created");
    const entryId = created.rows[0].entry_id as string;

    const verdict = await adminQuery(
      `select e.joined_at = p.stated_at     as joined_equals_stated,
              e.joined_at = p.confirmed_at  as joined_equals_confirmed,
              extract(epoch from (p.stated_at    - e.joined_at)) as stated_delta,
              extract(epoch from (p.confirmed_at - e.joined_at)) as confirmed_delta
         from public.new_client_waitlist_entries e
         join public.new_client_waitlist_entry_preferences p on p.entry_id = e.id
        where e.id = $1`,
      [entryId],
    );
    expect(verdict.rows, "the entry and its preference row must both exist").toHaveLength(1);

    expect(
      verdict.rows[0].joined_equals_stated,
      `joined_at and stated_at differ by ${verdict.rows[0].stated_delta}s`,
    ).toBe(true);
    expect(
      verdict.rows[0].joined_equals_confirmed,
      `joined_at and confirmed_at differ by ${verdict.rows[0].confirmed_delta}s`,
    ).toBe(true);

    const joined = await readStoredInstant(
      `select joined_at from public.new_client_waitlist_entries where id = $1`,
      [entryId],
    );
    const stated = await readStoredInstant(
      `select stated_at from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    const confirmed = await readStoredInstant(
      `select confirmed_at from public.new_client_waitlist_entry_preferences where entry_id = $1`,
      [entryId],
    );
    expect(joined).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}[+-]\d{2}$/);
    expect(stated).toBe(joined);
    expect(confirmed).toBe(joined);
  });

  it("leaves the public form and legacy import exactly as they were", async () => {
    const studio = await seedStudio("joined-at-untouched");

    const ancient = new Date("2020-01-01T00:00:00.000Z");
    const pub = await adminQuery(
      `insert into public.new_client_waitlist_entries (studio_id, name, email, source, joined_at)
       values ($1,'Web',$2,'public_booking',$3)
       returning joined_at <> $3::timestamptz                as overridden,
                 joined_at > now() - interval '5 minutes'    as is_fresh`,
      [studio.studioId, uniqueEmail("joined-at-public"), ancient],
    );
    expect(pub.rows[0].overridden, "the trigger must override a supplied public joined_at").toBe(true);
    expect(pub.rows[0].is_fresh).toBe(true);

    const asserted = new Date("2024-03-04T05:06:07.000Z");
    const imported = await adminQuery(
      `select * from public.import_legacy_waitlist_entry($1,$2,'Old',$3,$4,'operator_supplied',null)`,
      [studio.studioId, studio.userId, uniqueEmail("joined-at-legacy"), asserted],
    );
    expect(imported.rows[0].result).toBe("imported");
    const kept = await adminQuery(
      `select joined_at, joined_at_provenance from public.new_client_waitlist_entries where id = $1`,
      [imported.rows[0].entry_id],
    );
    expect(new Date(kept.rows[0].joined_at).toISOString()).toBe(asserted.toISOString());
    expect(kept.rows[0].joined_at_provenance).toBe("operator_supplied");
  });

  it("keeps the practitioner path's provenance unchanged", async () => {
    const studio = await seedStudio("joined-at-provenance");
    const created = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("joined-at-provenance")],
    );
    const row = await adminQuery(
      `select source, joined_at_provenance, created_by_practitioner_id
         from public.new_client_waitlist_entries where id = $1`,
      [created.rows[0].entry_id],
    );
    expect(row.rows[0].source).toBe("practitioner");
    expect(row.rows[0].joined_at_provenance).toBe("operator_supplied");
    expect(row.rows[0].created_by_practitioner_id).toBe(studio.practitionerId);
  });
});

describe("issuing a grant cannot deadlock against admission", () => {
  async function connect(): Promise<{ client: Client; pid: number }> {
    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    const pid = (await client.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
    return { client, pid };
  }

  it("does not deadlock when admission's lock order meets a concurrent issue", async () => {
    const studio = await seedStudio("deadlock-staged");
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("deadlock")],
    );
    const entryId = entry.rows[0].entry_id as string;

    const a = await connect();
    const b = await connect();
    try {
      await a.client.query("begin");
      await a.client.query(`select 1 from public.studios where id = $1 for update`, [
        studio.studioId,
      ]);

      const issuing = b.client
        .query(`select gi.result from public.issue_waitlist_preference_grant($1,$2,$3,24) gi`, [
          studio.studioId, entryId, studio.userId,
        ])
        .then((r) => ({ ok: true as const, v: r.rows[0].result as string }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      expect(await waitUntilBlocked(b.pid), "the issuer must block").not.toBeNull();

      const advancing = a.client
        .query(`select 1 from public.new_client_waitlist_entries where id = $1 for update`, [entryId])
        .then(() => ({ ok: true as const }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      const advanced = await advancing;
      expect(
        advanced.ok,
        `admission's entry lock failed with ${"code" in advanced ? advanced.code : ""} (40P01 = deadlock)`,
      ).toBe(true);

      await a.client.query("commit");
      const result = await issuing;
      expect(
        result.ok,
        `issuing failed with ${"code" in result ? result.code : ""} (40P01 = deadlock)`,
      ).toBe(true);
      expect(result.ok && result.v).toBe("issued");
    } finally {
      await a.client.query("rollback").catch(() => undefined);
      await a.client.end();
      await b.client.end();
    }
  });

  it("the reverse arrival order is equally safe", async () => {
    const studio = await seedStudio("deadlock-issue-admit");
    await openRound(studio, 5);
    const service = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Svc Consultation',30,true,'consultation') returning id`,
      [studio.studioId],
    );
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("deadlock2")],
    );
    const entryId = entry.rows[0].entry_id as string;

    const a = await connect();
    const b = await connect();
    try {
      await a.client.query("begin");
      const issued = await a.client.query(
        `select gi.result from public.issue_waitlist_preference_grant($1,$2,$3,24) gi`,
        [studio.studioId, entryId, studio.userId],
      );
      expect(issued.rows[0].result).toBe("issued");

      const admitting = b.client
        .query(`select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,null,72,1000)`, [
          studio.studioId, studio.userId, entryId, service.rows[0].id, "2026-10-01", "2026-10-31",
        ])
        .then((r) => ({ ok: true as const, v: r.rows[0].result as string }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      expect(await waitUntilBlocked(b.pid), "admission must queue behind the issuer").not.toBeNull();
      await a.client.query("commit");
      const result = await admitting;

      expect(result.ok, `admission failed with ${"code" in result ? result.code : ""}`).toBe(true);
      expect(result.ok && result.v).toBe("admitted");
    } finally {
      await a.client.end();
      await b.client.end();
    }
  });
});

describe("the studio lock mode is compatible with FK key-share", () => {
  async function connect(): Promise<{ client: Client; pid: number }> {
    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    const pid = (await client.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
    return { client, pid };
  }

  it("NO KEY UPDATE admits a KEY SHARE request; FOR UPDATE does not", async () => {
    const studio = await seedStudio("lockmode-matrix");
    async function conflicts(held: string, requested: string): Promise<boolean> {
      const a = await connect();
      const b = await connect();
      try {
        await a.client.query("begin");
        await a.client.query(`select 1 from public.studios where id = $1 ${held}`, [studio.studioId]);
        await b.client.query("begin");
        const pending = b.client
          .query(`select 1 from public.studios where id = $1 ${requested}`, [studio.studioId])
          .then(() => undefined, () => undefined);
        const blocked = (await waitUntilBlocked(b.pid)) !== null;
        await a.client.query("rollback");
        await pending;
        await b.client.query("rollback");
        return blocked;
      } finally {
        await a.client.end();
        await b.client.end();
      }
    }
    expect(await conflicts("for update", "for key share")).toBe(true);
    expect(await conflicts("for no key update", "for key share")).toBe(false);
    expect(await conflicts("for no key update", "for no key update")).toBe(true);
  });

  const LOCK_BEARING_COMMANDS: ReadonlyArray<readonly [string, string]> = [
    ["create_practitioner_waitlist_entry",
     "p_studio_id uuid, p_actor_user_id uuid, p_name text, p_email text, p_phone text, p_preference text"],
    ["import_legacy_waitlist_entry",
     "p_studio_id uuid, p_actor_user_id uuid, p_name text, p_email text, p_joined_at timestamp with time zone, p_provenance text, p_phone text"],
    ["set_waitlist_entry_availability",
     "p_studio_id uuid, p_entry_id uuid, p_actor_user_id uuid, p_preference text"],
    ["issue_waitlist_preference_grant",
     "p_studio_id uuid, p_entry_id uuid, p_actor_user_id uuid, p_ttl_hours integer"],
    ["revoke_waitlist_preference_grant",
     "p_studio_id uuid, p_entry_id uuid, p_actor_user_id uuid"],
    ["redeem_waitlist_preference_grant", "p_raw_token text, p_preference text"],
    ["set_studio_waitlist_admission_policy",
     "p_studio_id uuid, p_actor_user_id uuid, p_ranking_policy jsonb, p_invite_batch_default integer, p_invite_batch_max integer"],
    ["claim_new_client_waitlist_entries_ordered",
     "p_studio_id uuid, p_actor_user_id uuid, p_entry_ids uuid[]"],
    ["admit_new_client_waitlist_entry",
     "p_studio_id uuid, p_actor_user_id uuid, p_entry_id uuid, p_service_id uuid, p_start_date date, p_end_date date, p_allowed_weekdays smallint[], p_ttl_hours integer, p_fit integer, p_batch_item_id uuid"],
  ];

  function executableSql(src: string): string {
    const out = src.split("");
    const blank = (from: number, to: number) => {
      for (let k = from; k < to && k < out.length; k++) if (out[k] !== "\n") out[k] = " ";
    };
    let i = 0;
    while (i < src.length) {
      if (src.startsWith("--", i)) {
        const end = src.indexOf("\n", i);
        const stop = end === -1 ? src.length : end;
        blank(i, stop);
        i = stop;
        continue;
      }
      if (src.startsWith("/*", i)) {
        let depth = 0;
        let j = i;
        while (j < src.length) {
          if (src.startsWith("/*", j)) { depth++; j += 2; continue; }
          if (src.startsWith("*/", j)) { depth--; j += 2; if (depth === 0) break; continue; }
          j++;
        }
        blank(i, j);
        i = j;
        continue;
      }
      const dollar = /^\$([A-Za-z_]\w*)?\$/.exec(src.slice(i));
      if (dollar) {
        const tag = dollar[0];
        const end = src.indexOf(tag, i + tag.length);
        const stop = end === -1 ? src.length : end + tag.length;
        blank(i, stop);
        i = stop;
        continue;
      }
      if (src[i] === "'") {
        let j = i + 1;
        while (j < src.length) {
          if (src[j] === "'" && src[j + 1] === "'") { j += 2; continue; }
          if (src[j] === "'") { j++; break; }
          j++;
        }
        blank(i, j);
        i = j;
        continue;
      }
      i++;
    }
    return out.join("");
  }

  async function definitionOf(name: string, args: string): Promise<string | null> {
    const res = await adminQuery(
      `select prosrc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = $1
          and pg_get_function_identity_arguments(p.oid) = $2`,
      [name, args],
    );
    return res.rows.length === 1 ? (res.rows[0].prosrc as string) : null;
  }

  it.each(LOCK_BEARING_COMMANDS)(
    "%s takes the studio lock in the applied definition",
    async (name, args) => {
      const src = await definitionOf(name, args);
      expect(src, `${name}(${args}) is not in the applied chain at this signature`).not.toBeNull();
      const body = executableSql(src as string);
      expect(
        /from\s+public\.studios[^;]*for\s+no\s+key\s+update/i.test(body),
        `${name} must take: studios ... for no key update`,
      ).toBe(true);
      expect(
        /from\s+public\.studios[^;]*for\s+update\b/i.test(body),
        `${name} must not use the incompatible FOR UPDATE mode`,
      ).toBe(false);
    },
  );

  it("covers every command 0193 defines, at every signature", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync("supabase/migrations/0193_waitlist_admission_authority.sql", "utf8");
    const code = sql.split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");
    const definedNames = new Set<string>();
    const re = /create or replace function public\.(\w+)\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(code)) !== null) {
      const body = code.slice(m.index, code.indexOf("$$;", m.index));
      if (/returns trigger/.test(body)) continue;
      definedNames.add(m[1]);
    }
    expect(definedNames.size, "no commands parsed out of 0193").toBeGreaterThanOrEqual(9);

    const live = await adminQuery(
      `select p.proname as name, pg_get_function_identity_arguments(p.oid) as args
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = any($1::text[])
          and pg_get_function_result(p.oid) <> 'trigger'
          -- IMMUTABLE FUNCTIONS ARE EXEMPT, on PostgreSQL's own authority rather
          -- than by name: an IMMUTABLE function is declared not to access the
          -- database at all, so it can take no lock and a lock-presence
          -- assertion over it would assert nothing. provolatile = 'i' is that
          -- declaration, read from the catalogue, so the exemption cannot be
          -- claimed by a function that actually reads rows -- one that did would
          -- have to be stable or volatile to be correct, and would reappear here.
          and p.provolatile <> 'i'`,
      [[...definedNames]],
    );
    const listed = new Set(LOCK_BEARING_COMMANDS.map(([n, a]) => `${n}(${a})`));
    const unlisted = (live.rows as { name: string; args: string }[])
      .map((r) => `${r.name}(${r.args})`)
      .filter((k) => !listed.has(k));
    expect(
      unlisted,
      "a command or OVERLOAD exists without a lock-presence assertion; add it to LOCK_BEARING_COMMANDS or say why it is exempt",
    ).toEqual([]);
  });
});

describe("0193 writers do not deadlock the historical lifecycle writers", () => {
  async function connect(): Promise<{ client: Client; pid: number }> {
    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    const pid = (await client.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
    return { client, pid };
  }

  async function scenario(label: string) {
    const studio = await seedStudio(label);
    await openRound(studio, 5);
    const service = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Svc Consultation',30,true,'consultation') returning id`,
      [studio.studioId],
    );
    const mk = async (tag: string) => {
      const e = await adminQuery(
        `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
        [studio.studioId, studio.userId, uniqueEmail(`${label}-${tag}`)],
      );
      return e.rows[0].entry_id as string;
    };
    return { studio, serviceId: service.rows[0].id as string, mk };
  }

  async function race(
    entryId: string,
    lifecycleSql: string,
    lifecycleArgs: unknown[],
    otherSql: string,
    otherArgs: unknown[],
  ): Promise<{ lifecycle: string; other: string }> {
    const a = await connect();
    const b = await connect();
    try {
      await a.client.query("begin");
      await a.client.query(
        `select 1 from public.new_client_waitlist_entries where id = $1 for update`,
        [entryId],
      );

      const second = b.client
        .query(otherSql, otherArgs)
        .then((r) => ({ ok: true as const, row: r.rows[0] }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code ?? "?" }));
      await waitUntilBlocked(b.pid);

      const first = await a.client
        .query(lifecycleSql, lifecycleArgs)
        .then((r) => ({ ok: true as const, row: r.rows[0] }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code ?? "?" }));

      await a.client.query("commit").catch(() => undefined);
      const other = await second;
      await b.client.query("commit").catch(() => undefined);

      return {
        lifecycle: first.ok ? String(Object.values(first.row)[0]) : `SQLSTATE ${first.code}`,
        other: other.ok ? String(Object.values(other.row)[0]) : `SQLSTATE ${other.code}`,
      };
    } finally {
      await a.client.end();
      await b.client.end();
    }
  }

  const ISSUE = `select gi.result from public.issue_waitlist_preference_grant($1,$2,$3,24) gi`;
  const ADMIT = `select ar.result from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,null,72,1000) ar`;

  it("claim vs grant issue settles with no 40P01", async () => {
    const { studio, mk } = await scenario("lc-claim-issue");
    const entryId = await mk("shared");
    const r = await race(
      entryId,
      `select public.claim_new_client_waitlist_entry($1,$2,$3) as r`,
      [studio.studioId, entryId, studio.userId],
      ISSUE,
      [studio.studioId, entryId, studio.userId],
    );
    expect(r.lifecycle).toBe("claimed");
    expect(r.other).toBe("issued");
  });

  it("release vs grant issue settles with no 40P01", async () => {
    const { studio, mk } = await scenario("lc-release-issue");
    const entryId = await mk("shared");
    await adminQuery(`select public.claim_new_client_waitlist_entry($1,$2,$3)`, [
      studio.studioId, entryId, studio.userId,
    ]);
    const r = await race(
      entryId,
      `select public.release_new_client_waitlist_entry($1,$2,$3) as r`,
      [studio.studioId, entryId, studio.userId],
      ISSUE,
      [studio.studioId, entryId, studio.userId],
    );
    expect(r.other).toBe("issued");
    expect(r.lifecycle).not.toMatch(/^SQLSTATE/);
  });

  it("requeue vs grant issue settles with no 40P01", async () => {
    const { studio, mk } = await scenario("lc-requeue-issue");
    const entryId = await mk("shared");
    await adminQuery(`select public.claim_new_client_waitlist_entry($1,$2,$3)`, [
      studio.studioId, entryId, studio.userId,
    ]);
    await adminQuery(`select public.release_new_client_waitlist_entry($1,$2,$3)`, [
      studio.studioId, entryId, studio.userId,
    ]);
    const r = await race(
      entryId,
      `select public.requeue_new_client_waitlist_entry($1,$2,$3) as r`,
      [studio.studioId, entryId, studio.userId],
      ISSUE,
      [studio.studioId, entryId, studio.userId],
    );
    expect(r.other).toBe("issued");
    expect(r.lifecycle).not.toMatch(/^SQLSTATE/);
  });

  it("remove vs grant issue settles with no 40P01", async () => {
    const { studio, mk } = await scenario("lc-remove-issue");
    const entryId = await mk("shared");
    const r = await race(
      entryId,
      `select public.remove_new_client_waitlist_entry($1,$2,$3) as r`,
      [studio.studioId, entryId, studio.userId],
      ISSUE,
      [studio.studioId, entryId, studio.userId],
    );
    expect(["issued", "entry_closed"]).toContain(r.other);
    expect(r.other).not.toMatch(/^SQLSTATE/);
    expect(r.lifecycle).not.toMatch(/^SQLSTATE/);
  });

  it.each([
    ["claim", `select public.claim_new_client_waitlist_entry($1,$2,$3) as r`, false, "admitted"],
    ["release", `select public.release_new_client_waitlist_entry($1,$2,$3) as r`, true, "not_admissible"],
    ["remove", `select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, false, "not_admissible"],
  ])("admission vs %s settles with no deadlock and a legal outcome", async (_name, sql, needsClaim, expected) => {
    const { studio, serviceId, mk } = await scenario(`lc-admit-${_name}`);
    const entryId = await mk("shared");
    if (needsClaim) {
      await adminQuery(`select public.claim_new_client_waitlist_entry($1,$2,$3)`, [
        studio.studioId, entryId, studio.userId,
      ]);
    }
    const r = await race(
      entryId,
      sql,
      [studio.studioId, entryId, studio.userId],
      ADMIT,
      [studio.studioId, studio.userId, entryId, serviceId, "2026-10-01", "2026-10-31"],
    );
    expect(r.lifecycle, "the lifecycle writer deadlocked").not.toMatch(/^SQLSTATE/);
    expect(r.other, "admission deadlocked").not.toMatch(/^SQLSTATE/);
    expect(r.other).toBe(expected);
  });

  it("two concurrent 0193 writers still serialise on the studio", async () => {
    const { studio, mk } = await scenario("lc-serialise");
    const one = await mk("one");
    const a = await connect();
    const b = await connect();
    try {
      const two = await mk("two");
      await a.client.query("begin");
      await a.client.query(ISSUE, [studio.studioId, one, studio.userId]);
      const pending = b.client
        .query(ISSUE, [studio.studioId, two, studio.userId])
        .then((r) => r.rows[0].result as string);
      expect(
        await waitUntilBlocked(b.pid),
        "a second 0193 writer must still queue on the studio",
      ).not.toBeNull();
      await a.client.query("commit");
      expect(await pending).toBe("issued");
    } finally {
      await a.client.end();
      await b.client.end();
    }
  });
});

describe("the ranked claim does not deadlock against 0192's issuer", () => {
  async function connect(): Promise<{ client: Client; pid: number }> {
    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    const pid = (await client.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
    return { client, pid };
  }

  it("does not deadlock when a ranked claim meets the issuer's lock order", async () => {
    const studio = await seedStudio("ordered-vs-0192");
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("ordered")],
    );
    const entryId = entry.rows[0].entry_id as string;

    const a = await connect();
    const b = await connect();
    try {
      await a.client.query("begin");
      await a.client.query(`select 1 from public.studios where id = $1 for update`, [
        studio.studioId,
      ]);

      const claiming = b.client
        .query(
          `select oc.result from public.claim_new_client_waitlist_entries_ordered($1,$2,$3::uuid[]) oc`,
          [studio.studioId, studio.userId, [entryId]],
        )
        .then((r) => ({ ok: true as const, v: r.rows[0].result as string }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      expect(await waitUntilBlocked(b.pid), "the ranked claim must block").not.toBeNull();

      const advancing = await a.client
        .query(`select 1 from public.new_client_waitlist_entries where id = $1 for update`, [
          entryId,
        ])
        .then(() => ({ ok: true as const }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      expect(
        advancing.ok,
        `the issuer's entry lock failed with ${"code" in advancing ? advancing.code : ""} (40P01 = deadlock)`,
      ).toBe(true);

      await a.client.query("commit");
      const result = await claiming;
      expect(
        result.ok,
        `the ranked claim failed with ${"code" in result ? result.code : ""} (40P01 = deadlock)`,
      ).toBe(true);
      expect(result.ok && result.v).toBe("claimed");
    } finally {
      await a.client.query("rollback").catch(() => undefined);
      await a.client.end();
      await b.client.end();
    }
  });
});

describe("the admission round lock names the open round and nothing else", () => {
  async function connect(): Promise<{ client: Client; pid: number }> {
    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    const pid = (await client.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
    return { client, pid };
  }

  it("does not queue behind a lock held on a CLOSED round", async () => {
    const studio = await seedStudio("roundscope-closed");
    const r1 = await openRound(studio, 5);
    await adminQuery(
      `select public.close_new_client_waitlist_admission_round($1,$2)`,
      [studio.studioId, studio.userId],
    );
    await openRound(studio, 5);

    const service = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Svc Consultation',30,true,'consultation') returning id`,
      [studio.studioId],
    );
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("roundscope")],
    );

    const holder = await connect();
    const admitter = await connect();
    try {
      await holder.client.query("begin");
      await holder.client.query(
        `select 1 from public.studio_waitlist_admission_rounds where id = $1 for update`,
        [r1],
      );

      await admitter.client.query("begin");
      await admitter.client.query("set local statement_timeout = '4s'");
      const res = await admitter.client
        .query(
          `select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,$7,$8,1000)`,
          [
            studio.studioId, studio.userId, entry.rows[0].entry_id,
            service.rows[0].id, "2026-10-01", "2026-10-31", null, 72,
          ],
        )
        .then((r) => ({ ok: true as const, v: r.rows[0].result as string }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      expect(
        res.ok,
        `admission waited on a CLOSED round (${!res.ok ? res.code : ""}; 57014 = lock wait timeout)`,
      ).toBe(true);
      expect(res.ok && res.v).toBe("admitted");
      await admitter.client.query("commit");
    } finally {
      await holder.client.query("rollback").catch(() => undefined);
      await admitter.client.query("rollback").catch(() => undefined);
      await holder.client.end();
      await admitter.client.end();
    }
  });

  it("DOES queue behind a lock held on the OPEN round", async () => {
    const studio = await seedStudio("roundscope-open");
    const open = await openRound(studio, 5);

    const service = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Svc Consultation',30,true,'consultation') returning id`,
      [studio.studioId],
    );
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("roundscope-open")],
    );

    const holder = await connect();
    const admitter = await connect();
    try {
      await holder.client.query("begin");
      await holder.client.query(
        `select 1 from public.studio_waitlist_admission_rounds where id = $1 for update`,
        [open],
      );

      const admitting = admitter.client
        .query(
          `select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,$7,$8,1000)`,
          [
            studio.studioId, studio.userId, entry.rows[0].entry_id,
            service.rows[0].id, "2026-10-01", "2026-10-31", null, 72,
          ],
        )
        .then((r) => r.rows[0].result as string);

      expect(
        await waitUntilBlocked(admitter.pid),
        "admission must park on the OPEN round's lock",
      ).not.toBeNull();

      await holder.client.query("rollback");
      expect(await admitting).toBe("admitted");
    } finally {
      await holder.client.query("rollback").catch(() => undefined);
      await holder.client.end();
      await admitter.client.end();
    }
  });

  it("serialises admission against verified redemption at the round boundary", async () => {
    const studio = await seedStudio("roundrace");
    await openRound(studio, 2);
    const service = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Svc Consultation',30,true,'consultation') returning id`,
      [studio.studioId],
    );
    const mk = async (tag: string) => {
      const e = await adminQuery(
        `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
        [studio.studioId, studio.userId, uniqueEmail(`roundrace-${tag}`)],
      );
      return e.rows[0].entry_id as string;
    };

    const first = await adminQuery(
      `select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,$7,$8,1000)`,
      [
        studio.studioId, studio.userId, await mk("a"), service.rows[0].id,
        "2026-10-01", "2026-10-31", null, 72,
      ],
    );
    expect(first.rows[0].result).toBe("admitted");

    const begun = await adminQuery(
      `select * from public.begin_waitlist_invitation_proof($1, 30)`,
      [first.rows[0].raw_token],
    );
    const done = await adminQuery(
      `select * from public.complete_waitlist_invitation_proof($1,$2)`,
      [first.rows[0].raw_token, begun.rows[0].raw_challenge],
    );
    expect(done.rows[0].result).toBe("verified");

    const secondEntry = await mk("b");
    const redeemer = await connect();
    const admitter = await connect();
    try {
      await redeemer.client.query("begin");
      await redeemer.client.query(
        `select * from public.redeem_new_client_waitlist_invitation_verified($1,$2)`,
        [first.rows[0].raw_token, done.rows[0].raw_capability],
      );

      const admitting = admitter.client
        .query(
          `select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,$7,$8,1000)`,
          [
            studio.studioId, studio.userId, secondEntry, service.rows[0].id,
            "2026-10-01", "2026-10-31", null, 72,
          ],
        )
        .then((r) => r.rows[0].result as string);

      expect(
        await waitUntilBlocked(admitter.pid),
        "admission must serialise with an in-flight redemption on the same round",
      ).not.toBeNull();

      await redeemer.client.query("commit");

      expect(await admitting).toBe("admitted");

      const consumed = await adminQuery(
        `select public.waitlist_admission_round_consumed(
           (select id from public.studio_waitlist_admission_rounds
             where studio_id = $1 and closed_at is null)) as n`,
        [studio.studioId],
      );
      expect(consumed.rows[0].n, "one redeemed plus one live is two seats").toBe(2);
    } finally {
      await redeemer.client.query("rollback").catch(() => undefined);
      await redeemer.client.end();
      await admitter.client.end();
    }
  });
});

describe("service eligibility is held through admission commit", () => {
  async function connect(): Promise<{ client: Client; pid: number }> {
    const client = new Client({ connectionString: resolveLocalDbUrl() });
    await client.connect();
    const pid = (await client.query(`select pg_backend_pid() as pid`)).rows[0].pid as number;
    return { client, pid };
  }

  async function eligibleScenario(label: string, allowance = 5) {
    const studio = await seedStudio(label);
    await openRound(studio, allowance);
    const svc = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Consultation',30,true,'consultation') returning id`,
      [studio.studioId],
    );
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail(label)],
    );
    return {
      studio,
      serviceId: svc.rows[0].id as string,
      entryId: entry.rows[0].entry_id as string,
    };
  }

  const ADMIT_SQL =
    `select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,'2026-10-01','2026-10-31',null,72,1000)`;

  async function expectNoResidue(entryId: string) {
    const state = await adminQuery(
      `select e.status, e.claimed_at, e.claimed_by_practitioner_id, e.invited_at,
              (select count(*)::int from public.new_client_waitlist_invitations i
                where i.entry_id = e.id) as invitations,
              (select public.waitlist_admission_round_consumed(r.id)
                 from public.studio_waitlist_admission_rounds r
                where r.studio_id = e.studio_id and r.closed_at is null) as consumed
         from public.new_client_waitlist_entries e where e.id = $1`,
      [entryId],
    );
    const row = state.rows[0];
    expect(row.status).toBe("waiting");
    expect(row.claimed_at, "no partial claim may survive").toBeNull();
    expect(row.claimed_by_practitioner_id).toBeNull();
    expect(row.invited_at).toBeNull();
    expect(Number(row.invitations)).toBe(0);
    expect(Number(row.consumed)).toBe(0);
  }

  it("FOR KEY SHARE would NOT protect the eligibility columns, and FOR SHARE does", async () => {
    const { serviceId } = await eligibleScenario("lockmode");
    const holder = await connect();
    const writer = await connect();
    try {
      await holder.client.query("begin");
      await holder.client.query(
        `select 1 from public.services where id = $1 for key share`,
        [serviceId],
      );

      await writer.client.query("begin");
      await writer.client.query("set local statement_timeout = '4s'");
      const underKeyShare = await writer.client
        .query(`update public.services set active = false where id = $1`, [serviceId])
        .then(() => ({ ok: true as const }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));
      expect(
        underKeyShare.ok,
        "FOR KEY SHARE must NOT block a non-key UPDATE -- that is the trap",
      ).toBe(true);
      await writer.client.query("rollback");
      await holder.client.query("rollback");

      await holder.client.query("begin");
      await holder.client.query(
        `select 1 from public.services where id = $1 for share`,
        [serviceId],
      );
      await writer.client.query("begin");
      await writer.client.query("set local statement_timeout = '4s'");
      const underShare = await writer.client
        .query(`update public.services set active = false where id = $1`, [serviceId])
        .then(() => ({ ok: true as const }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));
      expect(underShare.ok, "FOR SHARE must block the eligibility UPDATE").toBe(false);
      expect(!underShare.ok && underShare.code, "blocked on the lock, not something else").toBe(
        "57014",
      );
    } finally {
      await holder.client.query("rollback").catch(() => undefined);
      await writer.client.query("rollback").catch(() => undefined);
      await holder.client.end();
      await writer.client.end();
    }
  });

  it("FOR SHARE still admits the FK key-share an ordinary booking needs", async () => {
    const { studio, serviceId } = await eligibleScenario("lockmode-fk");
    const holder = await connect();
    const booker = await connect();
    try {
      await holder.client.query("begin");
      await holder.client.query(
        `select 1 from public.services where id = $1 for share`,
        [serviceId],
      );

      await booker.client.query("begin");
      await booker.client.query("set local statement_timeout = '4s'");
      const booked = await booker.client
        .query(
          `insert into public.appointments
             (studio_id, client_id, service_id, starts_at, ends_at,
              duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
           values ($1,$2,$3,
                   now() + interval '1 day', now() + interval '1 day 30 minutes',
                   30, 0, now() + interval '1 day 30 minutes', 'confirmed')
           returning id`,
          [studio.studioId, studio.clientId, serviceId],
        )
        .then(() => ({ ok: true as const }))
        .catch((e: { code?: string; message?: string }) => ({ ok: false as const, code: e.code, message: e.message }));
      expect(
        booked.ok,
        `an FK key-share must not be blocked (${!booked.ok ? `${booked.code}: ${booked.message}` : ""})`,
      ).toBe(true);
      await booker.client.query("rollback");
    } finally {
      await holder.client.query("rollback").catch(() => undefined);
      await booker.client.query("rollback").catch(() => undefined);
      await holder.client.end();
      await booker.client.end();
    }
  });

  it("UPDATE FIRST: admission waits, then refuses against the committed new state", async () => {
    const { studio, serviceId, entryId } = await eligibleScenario("interleave-update-first");
    const updater = await connect();
    const admitter = await connect();
    try {
      await updater.client.query("begin");
      await updater.client.query(
        `update public.services set active = false where id = $1`,
        [serviceId],
      );

      const admitting = admitter.client
        .query(ADMIT_SQL, [studio.studioId, studio.userId, entryId, serviceId])
        .then((r) => r.rows[0].result as string);

      const parked = await waitUntilBlocked(admitter.pid);

      await updater.client.query("commit");

      expect(
        await admitting,
        "admission must refuse against the COMMITTED state, not the snapshot it first saw",
      ).toBe("invalid_service");
      await expectNoResidue(entryId);
      expect(parked, "and it must have parked on the in-flight update to do so").not.toBeNull();
    } finally {
      await updater.client.query("rollback").catch(() => undefined);
      await updater.client.end();
      await admitter.client.end();
    }
  });

  it("UPDATE FIRST, rolled back: admission proceeds on the state that actually stands", async () => {
    const { studio, serviceId, entryId } = await eligibleScenario("interleave-rollback");
    const updater = await connect();
    const admitter = await connect();
    try {
      await updater.client.query("begin");
      await updater.client.query(
        `update public.services set active = false where id = $1`,
        [serviceId],
      );
      const admitting = admitter.client
        .query(ADMIT_SQL, [studio.studioId, studio.userId, entryId, serviceId])
        .then((r) => r.rows[0].result as string);
      const parked = await waitUntilBlocked(admitter.pid);

      await updater.client.query("rollback");

      expect(await admitting, "the service is still eligible, so admission proceeds").toBe(
        "admitted",
      );
      expect(parked, "admission must have contended for the service row").not.toBeNull();
    } finally {
      await updater.client.query("rollback").catch(() => undefined);
      await updater.client.end();
      await admitter.client.end();
    }
  });

  it("ADMISSION FIRST: an eligibility UPDATE cannot complete while admission is open", async () => {
    const { studio, serviceId, entryId } = await eligibleScenario("interleave-admit-first");
    const admitter = await connect();
    const updater = await connect();
    try {
      await admitter.client.query("begin");
      const res = await admitter.client.query(ADMIT_SQL, [
        studio.studioId, studio.userId, entryId, serviceId,
      ]);
      expect(res.rows[0].result).toBe("admitted");

      const updating = updater.client
        .query("begin")
        .then(() =>
          updater.client.query(`update public.services set active = false where id = $1`, [
            serviceId,
          ]),
        )
        .then(() => ({ ok: true as const }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }));

      expect(
        await waitUntilBlocked(updater.pid),
        "the eligibility update must park while the admission transaction is open",
      ).not.toBeNull();

      await admitter.client.query("commit");

      expect((await updating).ok, "the update proceeds after admission commits").toBe(true);
      await updater.client.query("commit");

      const live = await adminQuery(
        `select count(*)::int as n from public.new_client_waitlist_invitations where entry_id = $1`,
        [entryId],
      );
      expect(Number(live.rows[0].n)).toBe(1);
    } finally {
      await admitter.client.query("rollback").catch(() => undefined);
      await updater.client.query("rollback").catch(() => undefined);
      await admitter.client.end();
      await updater.client.end();
    }
  });

  it("ADMISSION FIRST, refused: the lock is released and the update proceeds", async () => {
    const studio = await seedStudio("interleave-refused");
    await openRound(studio, 5);
    const svc = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Laser',30,true,'treatment') returning id`,
      [studio.studioId],
    );
    const entry = await adminQuery(
      `select * from public.create_practitioner_waitlist_entry($1,$2,'P',$3,null,null)`,
      [studio.studioId, studio.userId, uniqueEmail("interleave-refused")],
    );
    const res = await adminQuery(ADMIT_SQL, [
      studio.studioId, studio.userId, entry.rows[0].entry_id, svc.rows[0].id,
    ]);
    expect(res.rows[0].result).toBe("invalid_service");
    const after = await adminQuery(
      `update public.services set modality = 'consultation' where id = $1 returning modality`,
      [svc.rows[0].id],
    );
    expect(after.rows[0].modality).toBe("consultation");
    await expectNoResidue(entry.rows[0].entry_id);
  });
});
