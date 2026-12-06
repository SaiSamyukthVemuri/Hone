import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  adminQuery,
  adminTx,
  asUser,
  seedStudio,
  type SeededStudio,
} from "@/tests/db/helpers/harness";

async function insertBareStudio(label: string): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.studios (id, name, owner_email) values ($1, $2, $3)`,
    [id, `Bare ${label}`, `bare-${id.slice(0, 8)}@harness.local`],
  );
  return id;
}

async function admissionRow(studioId: string) {
  const { rows } = await adminQuery(
    `select new_client_admission_mode              as mode,
            new_client_admission_mode_set_at       as set_at,
            new_client_admission_mode_set_by       as set_by,
            created_at
       from public.studios
      where id = $1`,
    [studioId],
  );
  return rows[0] as {
    mode: string;
    set_at: Date | null;
    set_by: string | null;
    created_at: Date;
  };
}

describe("0205: a studio created now is SYSTEM-INITIALIZED, not legacy", () => {
  let studioId: string;

  beforeAll(async () => {
    studioId = await insertBareStudio("sysinit");
  });

  it("A. a bare insert yields mode=open, set_at NON-NULL, set_by NULL", async () => {
    const row = await admissionRow(studioId);
    expect(row.mode, "the product ruling is that a new studio starts OPEN").toBe("open");
    expect(row.set_at, "set_at must be stamped at creation by the 0205 default").not.toBeNull();
    expect(
      row.set_by,
      "set_by must stay NULL: the owner practitioner does not exist at insert time",
    ).toBeNull();
  });

  it("A2. the stamp comes from the DATABASE clock, in the insert's own transaction", async () => {
    const row = await admissionRow(studioId);
    expect(row.set_at!.getTime()).toBe(row.created_at.getTime());
  });

  it("the three fields together read as SYSTEM-INITIALIZED, the new middle state", async () => {
    const row = await admissionRow(studioId);
    expect({ stamped: row.set_at !== null, ownerChanged: row.set_by !== null }).toEqual({
      stamped: true,
      ownerChanged: false,
    });
  });
});

describe("the shipped column comments are what the catalog actually holds", () => {
  const description = async (column: string): Promise<string> => {
    const { rows } = await adminQuery(
      `select col_description(a.attrelid, a.attnum) as d
         from pg_attribute a
        where a.attrelid = 'public.studios'::regclass
          and a.attname = $1`,
      [column],
    );
    expect(rows.length, `${column} is not a column of public.studios`).toBe(1);
    const d = rows[0].d as string | null;
    expect(d, `${column} carries no catalog comment`).toBeTruthy();
    return d!;
  };

  const EXPECTED: Readonly<Record<string, string>> = {
    new_client_admission_mode_set_at: "When the persisted new-client admission authority was last initialized or changed. NON-NULL means the authority IS initialized - by the system at studio creation (0205 column default, new_client_admission_mode_set_by NULL), or by an owner choosing a mode through set_new_client_admission_mode (set_by non-null). Written by either of those product paths the value is the DATABASE clock. NULL means it was never initialized: a pre-0204 row still carrying 0204's backfill default, for which the legacy/unstamped transition rule applies - as it does to a row whose INSERT supplied NULL explicitly, which is possible for the reason given below. Read set_by to tell system initialization from an owner's change - this column alone no longer distinguishes them. NOT VALIDATED AT INSERT: public.studios has no INSERT trigger, so a direct INSERT may write any value in either column and nothing checks it. The guard polices UPDATE only, so this description covers the product paths named above - not an exhaustive account of what the column can hold.",
    new_client_admission_mode_set_by: "WHO set the mode. For a value written through set_new_client_admission_mode - which RESOLVES this value from auth.uid() rather than accepting one - this is the practitioner the DATABASE resolved from auth.uid() at that moment, never an id the browser supplied. NULL means no owner has changed the mode: either the row was system-initialized at studio creation (set_at non-null) or it predates 0204 entirely (set_at NULL), and set_at is what separates those two. NOT VALIDATED AT INSERT, AND THIS MATTERS FOR AUDIT: there is no foreign key and no INSERT trigger on public.studios, so a direct INSERT may write any uuid here - one identifying no practitioner, or a practitioner of another studio - and nothing refuses it. A non-null value is trustworthy provenance only for a row whose mode was set through that command; the scoped permit guard polices UPDATE, not creation. Deliberately NOT a foreign key: a second studios<->practitioners relationship would make the established practitioners -> studio:studios(*) PostgREST embed ambiguous. Integrity for owner changes comes from set_new_client_admission_mode plus that guard, not from a constraint, and the value outlives the practitioner row.",
  };

  const MONOPOLY: readonly [RegExp, string][] = [
    [/cannot be anything but null/i, "calls the NULL structurally forced"],
    [/only writer that sets it/i, "claims a single-writer monopoly"],
    [/only update the guard admits/i, "claims a monopoly on admitted UPDATEs"],
    [/\btwo writers\b/i, "makes a writer-count claim at all"],
  ];

  const expectNoMonopoly = (column: string, d: string): void => {
    for (const [pattern, why] of MONOPOLY) {
      expect(d, `${column} ${why}: ${pattern}`).not.toMatch(pattern);
    }
  };

  const COMMENT_INVENTORY: Readonly<Record<string, string>> = {
    client_cancellation_enabled:
      "c6cd2ae72320a7a98f58950cea9556614703294df8439225a448b3d755477673",
    client_reschedule_enabled:
      "aa1447d5fc9f94a983900a0922b5be50c5a0edb67e63bedeffd6aa69291390d1",
    clinical_corrections_enabled:
      "3b8c4165432a7fd5927868371a95ecfa97371e7a72872ba00e82f8ff79156d93",
    clinical_finalization_enabled:
      "a2d9e5b5b61f58a366b26f995d73b1983a1be23dc204019b8ccee24c6ca75d2b",
    late_cancel_fee_enabled:
      "407e596381a30c1531e878b536a44f70a8a22fd21f2e4d6ff70322a294184d49",
    late_cancel_fee_mode:
      "15c2c388bab018d01204903f7ec5d2ee83cef2bc6815e397031894e83dba8f93",
    late_cancel_fee_percent_bp:
      "45b13b7c387ce1077559d53d9416bf9c21ee3abd22ef97722e1469df88c70683",
    public_practitioner_choice_enabled:
      "565db291ebdfb12bc1a5d18681d6cf9f74b4c75448d564961e8eaabe6ce4b5ef",
    new_client_admission_mode:
      "5c1b48c3cc5f16135eb06e5467dc206210462bf397a73359e83c9a8ddf04ccc7",
    new_client_admission_mode_set_at:
      "29446438ca37fd699cb4236db723dff886af71ea7a9664f0f8fcf43ae657ff36",
    new_client_admission_mode_set_by:
      "513cea62d9707129b193abd53dd819ec7c61230a2542313b9bbd6f4c94a8c69e",
    no_show_fee_enabled:
      "11e6f8e0542811dfb67891ee80b7096213498171ca12a89892b7920a47a34a54",
    no_show_fee_mode:
      "9e8c3a75baa97239ad974fc539dc25f3b4f8ac3305f5e3c7281cefa37c9a145b",
    no_show_fee_percent_bp:
      "5e70664789cc588e33701109d5207987be65b259fb353def5be192f6340f5f6f",
    postcare_delivery_mode:
      "d857913bed26e5c61ec91162bf59d1a8680edd88605ba179861df3bcf0e0af56",
    send_intake_reminders:
      "8b925c11f89dd93809b01711a25199fa3526ee61ac9ffeeb2c38d6fe5d616cf6",
    time_format_preference:
      "bb4f8a9f352072719fa9155f9301c0b59c5171de48e8913eedad7a70d65a8f0a",
  };

  it("public.studios carries NO table-level comment, so one cannot be added unnoticed", async () => {
    const { rows } = await adminQuery(
      `select count(*)::int as n
         from pg_description
        where objoid = 'public.studios'::regclass
          and classoid = 'pg_class'::regclass
          and objsubid = 0`,
    );
    expect(
      rows[0].n,
      "a table-level comment appeared on public.studios; 0205 ships column comments only",
    ).toBe(0);
  });

  it("the commented-column inventory of public.studios is exactly the approved one", async () => {
    const { rows } = await adminQuery(
      `select a.attname as col,
              encode(sha256(col_description(a.attrelid, a.attnum)::bytea), 'hex') as digest
         from pg_attribute a
        where a.attrelid = 'public.studios'::regclass
          and a.attnum > 0
          and not a.attisdropped
          and col_description(a.attrelid, a.attnum) is not null
        order by a.attname`,
    );
    const actual = Object.fromEntries(
      rows.map((r) => [r.col as string, r.digest as string]),
    );
    expect(
      Object.keys(actual).sort(),
      "the SET of commented columns on public.studios changed: a comment was added or removed",
    ).toEqual(Object.keys(COMMENT_INVENTORY).sort());
    for (const [col, digest] of Object.entries(COMMENT_INVENTORY)) {
      expect(
        actual[col],
        `public.studios.${col}'s comment text changed; if that was deliberate, update its digest in the same commit`,
      ).toBe(digest);
    }
  });

  it("APPLIED 0205 ships exactly two COMMENT statements, on exactly the two approved columns", async () => {
    const { rows } = await adminQuery(
      `select array_to_string(statements, E'\n') as sql
         from supabase_migrations.schema_migrations
        where version = $1`,
      ["0205"],
    );
    expect(rows.length, "migration 0205 is not recorded as applied").toBe(1);
    const appliedCode = (rows[0].sql as string)
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("--"))
      .join("\n");
    const targets = [
      ...appliedCode.matchAll(
        /\bcomment\s+on\s+column\s+public\.studios\.(\w+)\s+is\b/gi,
      ),
    ].map((m) => m[1]);
    expect(
      targets,
      "applied 0205 must COMMENT exactly the two admission-provenance columns, in order",
    ).toEqual([
      "new_client_admission_mode_set_at",
      "new_client_admission_mode_set_by",
    ]);
    expect(
      [...appliedCode.matchAll(/\bcomment\s+on\b/gi)].length,
      "applied 0205 must ship no OTHER literal COMMENT statement - a table, a function, or another column - in any letter case. Scoped to literal top-level statements: dynamic SQL built by concatenation is out of scope and is documented as such above",
    ).toBe(2);
  });

  it("NO column comment on public.studios carries the withdrawn claim family", async () => {
    const { rows } = await adminQuery(
      `select a.attname as col, col_description(a.attrelid, a.attnum) as d
         from pg_attribute a
        where a.attrelid = 'public.studios'::regclass
          and a.attnum > 0
          and not a.attisdropped
          and col_description(a.attrelid, a.attnum) is not null
        order by a.attname`,
    );
    expect(
      rows.length,
      "public.studios should carry commented columns; zero means this sweep is vacuous",
    ).toBeGreaterThan(0);
    for (const row of rows) {
      expectNoMonopoly(`studios.${row.col as string}`, row.d as string);
    }
  });

  it("set_at describes INITIALIZED state, with no owner-choice and no exhaustive origin claim", async () => {
    const d = await description("new_client_admission_mode_set_at");
    expect(d, "set_at's catalog comment is not the approved value").toBe(
      EXPECTED.new_client_admission_mode_set_at,
    );
    expect(d, "set_at must describe initialization").toMatch(/initialized/i);
    expect(d, "set_at must name set_by as the discriminator").toMatch(
      /new_client_admission_mode_set_by/,
    );
    expect(
      d,
      "non-null set_at must NOT be described as an owner's choice",
    ).not.toMatch(/no owner has\s+chosen a mode/i);
    expect(d, "set_at must disclaim INSERT-time validation").toMatch(
      /NOT VALIDATED AT INSERT/,
    );
    expect(d, "set_at must name the missing INSERT trigger").toMatch(
      /no INSERT trigger/i,
    );
    expectNoMonopoly("set_at", d);
  });

  it("set_by scopes auth.uid() provenance to the command and claims no monopoly", async () => {
    const d = await description("new_client_admission_mode_set_by");
    expect(d, "set_by's catalog comment is not the approved value").toBe(
      EXPECTED.new_client_admission_mode_set_by,
    );
    expect(d, "set_by must distinguish system initialization").toMatch(
      /system-initialized|system initialization/i,
    );
    expect(d, "set_by must still identify the pre-0204 legacy case").toMatch(
      /predates 0204|set_at NULL/i,
    );
    expect(d, "set_by must name the missing INSERT trigger").toMatch(
      /no INSERT trigger/i,
    );
    expect(d, "set_by must name set_new_client_admission_mode").toMatch(
      /set_new_client_admission_mode/,
    );
    expect(d, "set_by must say that command RESOLVES the value").toMatch(/resolves/i);
    expect(d, "set_by must attribute the value to auth.uid()").toMatch(/auth\.uid\(\)/);
    expect(d, "set_by must record that it is not a foreign key").toMatch(
      /not a foreign key/i,
    );
    expect(d, "set_by must disclaim INSERT-time validation").toMatch(
      /NOT VALIDATED AT INSERT/,
    );
    expect(d, "set_by must say the guard polices UPDATE, not creation").toMatch(
      /polices UPDATE, not creation/,
    );
    expect(d, "set_by must keep the no-foreign-key rationale").toMatch(
      /PostgREST embed ambiguous/,
    );
    expectNoMonopoly("set_by", d);
  });
});

describe("the DEFAULT cannot backfill, and an explicit NULL still means legacy", () => {
  it("an insert that explicitly names set_at NULL keeps NULL", async () => {
    const id = randomUUID();
    await adminQuery(
      `insert into public.studios
         (id, name, owner_email, new_client_admission_mode_set_at)
       values ($1, $2, $3, null)`,
      [id, "Explicit legacy", `legacy-${id.slice(0, 8)}@harness.local`],
    );
    const row = await admissionRow(id);
    expect(row.mode).toBe("open");
    expect(row.set_at, "an explicitly-NULL set_at must survive the default").toBeNull();
    expect(row.set_by).toBeNull();
  });
});

describe("the fresh owner may choose ANY mode immediately — no cutover ceremony", () => {
  let studio: SeededStudio;

  beforeAll(async () => {
    studio = await seedStudio("admission-fresh");
  });

  const choose = (mode: string) =>
    asUser(studio.userId, (query) =>
      query("select * from public.set_new_client_admission_mode($1, $2)", [
        studio.studioId,
        mode,
      ]),
    );

  it("C1. Open is accepted directly — the regression this migration closes", async () => {
    const { rows } = await choose("open");
    expect(rows[0].outcome, "a NEW studio must never be told to choose Waitlist first").toBe(
      "ok",
    );
    expect(rows[0].outcome).not.toBe("legacy_waitlist_cutover_required");
    expect(rows[0].mode).toBe("open");
  });

  it("C2. Closed is accepted directly too", async () => {
    const { rows } = await choose("closed");
    expect(rows[0].outcome).toBe("ok");
    expect(rows[0].mode).toBe("closed");
  });

  it("E. Waitlist works normally and records the OWNER in set_by", async () => {
    const { rows } = await choose("waitlist");
    expect(rows[0].outcome).toBe("ok");
    expect(rows[0].mode).toBe("waitlist");

    const row = await admissionRow(studio.studioId);
    expect(row.mode).toBe("waitlist");
    expect(row.set_at).not.toBeNull();
    expect(
      row.set_by,
      "an OWNER change must record the practitioner the database resolved",
    ).toBe(studio.practitionerId);
  });

  it("F. Waitlist -> Open works, and set_by stays the owner", async () => {
    await choose("waitlist");
    const { rows } = await choose("open");
    expect(rows[0].outcome).toBe("ok");
    expect(rows[0].mode).toBe("open");

    const row = await admissionRow(studio.studioId);
    expect(row.mode).toBe("open");
    expect(row.set_by).toBe(studio.practitionerId);
  });

  it("set_by moving from NULL to the owner is what marks the hand-over", async () => {
    const row = await admissionRow(studio.studioId);
    expect(row.set_by).not.toBeNull();
  });
});

describe("D. the legacy transition guard is UNCHANGED for genuinely unstamped rows", () => {
  let studio: SeededStudio;

  beforeAll(async () => {
    studio = await seedStudio("admission-legacy");
    await adminQuery(
      `do $$
       begin
         perform set_config('hone.admission_mode_studio_id', '${studio.studioId}', true);
         update public.studios
            set new_client_admission_mode        = 'open',
                new_client_admission_mode_set_at = null,
                new_client_admission_mode_set_by = null
          where id = '${studio.studioId}';
       end $$;`,
    );
  });

  it("the row really is unstamped before the assertions below", async () => {
    const row = await admissionRow(studio.studioId);
    expect(row.set_at, "setup did not produce an unstamped row").toBeNull();
  });

  const choose = (mode: string) =>
    asUser(studio.userId, (query) =>
      query("select * from public.set_new_client_admission_mode($1, $2)", [
        studio.studioId,
        mode,
      ]),
    );

  it("D1. a pre-0204 row still CANNOT move directly to Open", async () => {
    const { rows } = await choose("open");
    expect(rows[0].outcome).toBe("legacy_waitlist_cutover_required");
  });

  it("D2. a pre-0204 row still CANNOT move directly to Closed", async () => {
    const { rows } = await choose("closed");
    expect(rows[0].outcome).toBe("legacy_waitlist_cutover_required");
  });

  it("D3. Waitlist is still the way out, and it stamps the row", async () => {
    const { rows } = await choose("waitlist");
    expect(rows[0].outcome).toBe("ok");
    const row = await admissionRow(studio.studioId);
    expect(row.set_at).not.toBeNull();
    expect(row.set_by).toBe(studio.practitionerId);
  });

  it("D4. and after that cutover write, Open is available — unchanged behaviour", async () => {
    const { rows } = await choose("open");
    expect(rows[0].outcome).toBe("ok");
  });
});

describe("G. an owner-stamped WAITLIST studio is untouched by any of this", () => {
  let studio: SeededStudio;

  beforeAll(async () => {
    studio = await seedStudio("admission-willow-analogue");
    await asUser(studio.userId, (query) =>
      query("select * from public.set_new_client_admission_mode($1, $2)", [
        studio.studioId,
        "waitlist",
      ]),
    );
  });

  it("stays persisted WAITLIST across an unrelated studios update", async () => {
    const before = await admissionRow(studio.studioId);
    expect(before.mode).toBe("waitlist");

    await adminQuery(`update public.studios set name = $2 where id = $1`, [
      studio.studioId,
      "Renamed, admission untouched",
    ]);

    const after = await admissionRow(studio.studioId);
    expect(after.mode).toBe("waitlist");
    expect(after.set_at!.getTime()).toBe(before.set_at!.getTime());
    expect(after.set_by).toBe(before.set_by);
  });
});

const MIGRATION_SQL = readFileSync(
  path.join(process.cwd(), "supabase/migrations/0205_new_studio_admission_default.sql"),
  "utf8",
);

const REPAIR_SQL = (() => {
  const m = /-- >>> 0205 APPLY-TIME REPAIR BEGIN\n([\s\S]*?)-- <<< 0205 APPLY-TIME REPAIR END/.exec(
    MIGRATION_SQL,
  );
  if (!m) throw new Error("0205: the apply-time repair markers are gone from the migration");
  return m[1];
})();

const CENSUS_IDS: string[] = (() => {
  const block = /k_census constant uuid\[\] := array\[([\s\S]*?)\];/.exec(MIGRATION_SQL);
  if (!block) throw new Error("0205: the census id set is gone from the migration");
  const ids = [...block[1].matchAll(/'([0-9a-f-]{36})'::uuid/g)].map((m) => m[1]);
  if (ids.length === 0) throw new Error("0205: the census id set is empty");
  return ids;
})();

async function installCensusLineage(): Promise<void> {
  for (const id of CENSUS_IDS) {
    await adminQuery(`delete from public.studios where id = $1`, [id]);
    await adminQuery(
      `insert into public.studios (id, name, owner_email) values ($1, $2, $3)`,
      [id, `Census ${id.slice(0, 8)}`, `census-${id.slice(0, 8)}@harness.local`],
    );
  }
}

async function dropCensusMember(id: string): Promise<void> {
  await adminQuery(`delete from public.studios where id = $1`, [id]);
}

async function setGuardMode(mode: "O" | "A" | "R" | "D"): Promise<void> {
  const verb = {
    O: "enable trigger",
    A: "enable always trigger",
    R: "enable replica trigger",
    D: "disable trigger",
  }[mode];
  await adminQuery(`alter table public.studios ${verb} studios_admission_mode_guard`);
}

async function guardDef(): Promise<string> {
  const { rows } = await adminQuery(
    `select pg_get_triggerdef(t.oid) as def
       from pg_trigger t
      where t.tgrelid = 'public.studios'::regclass
        and t.tgname = 'studios_admission_mode_guard'
        and not t.tgisinternal`,
  );
  return rows[0].def as string;
}

async function installImposterGuard(
  timing: string,
  fn: "imposter" | "real",
  whenClause = "",
): Promise<void> {
  await adminQuery(
    `create or replace function public.__hone_imposter_guard() returns trigger
       language plpgsql as $$ begin return new; end $$`,
  );
  await adminQuery(`drop trigger studios_admission_mode_guard on public.studios`);
  const target =
    fn === "real" ? "public.studios_admission_mode_guard()" : "public.__hone_imposter_guard()";
  await adminQuery(
    `create trigger studios_admission_mode_guard ${timing} on public.studios
       for each row ${whenClause} execute function ${target}`,
  );
}

async function restoreGuard(def: string): Promise<void> {
  await adminQuery(
    `drop trigger if exists studios_admission_mode_guard on public.studios`,
  );
  await adminQuery(def);
  await adminQuery(`drop function if exists public.__hone_imposter_guard()`);
}

async function censusPresent(): Promise<number> {
  const { rows } = await adminQuery(
    `select count(*)::int as n from public.studios where id = any($1::uuid[])`,
    [CENSUS_IDS],
  );
  return rows[0].n as number;
}

beforeAll(installCensusLineage);

async function makeWindowRow(studioId: string): Promise<void> {
  await adminQuery(
    `do $$
     begin
       perform set_config('hone.admission_mode_studio_id', '${studioId}'::uuid::text, true);
       update public.studios
          set new_client_admission_mode        = 'open',
              new_client_admission_mode_set_at = null,
              new_client_admission_mode_set_by = null
        where id = '${studioId}'::uuid;
     end $$;`,
  );
}

describe("the apply-time repair closes the census-to-apply window", () => {
  let studio: SeededStudio;

  beforeAll(async () => {
    studio = await seedStudio("admission-window");
    await makeWindowRow(studio.studioId);
  });

  const choose = (mode: string) =>
    asUser(studio.userId, (query) =>
      query("select * from public.set_new_client_admission_mode($1, $2)", [
        studio.studioId,
        mode,
      ]),
    );

  it("the census set is read from the migration, not pinned here", () => {
    expect(CENSUS_IDS.length, "the census enumerated seven studios").toBe(7);
    for (const id of CENSUS_IDS) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    }
  });

  it("RED BEFORE: the window row is misclassified as legacy and refuses Open", async () => {
    const row = await admissionRow(studio.studioId);
    expect(row.set_at, "setup did not produce the window shape").toBeNull();
    expect(
      CENSUS_IDS,
      "a seeded studio must NOT be a census member — that is what makes it eligible",
    ).not.toContain(studio.studioId);

    const { rows } = await choose("open");
    expect(rows[0].outcome).toBe("legacy_waitlist_cutover_required");
  });

  it("GREEN AFTER: the migration's own repair block stamps it, and Open is accepted", async () => {
    await adminQuery(REPAIR_SQL);

    const row = await admissionRow(studio.studioId);
    expect(row.set_at, "the repair must stamp the window row").not.toBeNull();
    expect(
      row.set_at!.getTime(),
      "set_at must be the row's creation instant, not the apply instant",
    ).toBe(row.created_at.getTime());
    expect(row.set_by, "a system repair records no actor").toBeNull();
    expect(row.mode).toBe("open");

    const { rows } = await choose("open");
    expect(rows[0].outcome, "the new owner must now be able to choose Open").toBe("ok");
  });

  it("IDEMPOTENT: a second run changes nothing it already did", async () => {
    const before = await admissionRow(studio.studioId);
    await adminQuery(REPAIR_SQL);
    const after = await admissionRow(studio.studioId);
    expect(after.set_at!.getTime()).toBe(before.set_at!.getTime());
    expect(after.set_by).toBe(before.set_by);
    expect(after.mode).toBe(before.mode);
  });
});

describe("FAIL CLOSED #2: an unpermitted admission write must be REFUSED", () => {
  let candidate: SeededStudio;
  let realDef: string;

  beforeAll(async () => {
    await installCensusLineage();
    candidate = await seedStudio("admission-guard-probe");
    realDef = await guardDef();
  });

  beforeEach(async () => {
    await setGuardMode("O");
    await makeWindowRow(candidate.studioId);
  });

  const repairAsRole = (role: "origin" | "replica" | "local") =>
    adminTx(async (q) => {
      await q(`set local session_replication_role = '${role}'`);
      return q(REPAIR_SQL);
    });

  const PROBE_REFUSAL = /was NOT refused|not being policed/i;

  const defeated: ReadonlyArray<{
    name: string;
    arrange: () => Promise<void>;
    run: () => Promise<unknown>;
  }> = [
    {
      name: "DISABLED trigger",
      arrange: () => setGuardMode("D"),
      run: () => adminQuery(REPAIR_SQL),
    },
    {
      name: "REPLICA-only trigger under an origin session",
      arrange: () => setGuardMode("R"),
      run: () => adminQuery(REPAIR_SQL),
    },
    {
      name: "ordinary trigger under a REPLICA session",
      arrange: async () => undefined,
      run: () => repairAsRole("replica"),
    },
    {
      name: "same name, DIFFERENT FUNCTION",
      arrange: () => installImposterGuard("before update", "imposter"),
      run: () => adminQuery(REPAIR_SQL),
    },
    {
      name: "real function, WRONG EVENT (after insert)",
      arrange: () => installImposterGuard("after insert", "real"),
      run: () => adminQuery(REPAIR_SQL),
    },
    {
      name: "real function scoped to OTHER COLUMNS (update of name)",
      arrange: () => installImposterGuard("before update of name", "real"),
      run: () => adminQuery(REPAIR_SQL),
    },
    {
      name: "real function with WHEN (false)",
      arrange: () => installImposterGuard("before update", "real", "when (false)"),
      run: () => adminQuery(REPAIR_SQL),
    },
    {
      name: "real function firing ONLY on set_by changes (WHEN on the wrong column)",
      arrange: () =>
        installImposterGuard(
          "before update",
          "real",
          "when (new.new_client_admission_mode_set_by is distinct from old.new_client_admission_mode_set_by)",
        ),
      run: () => adminQuery(REPAIR_SQL),
    },
  ];

  for (const shape of defeated) {
    it(`aborts and writes nothing: ${shape.name}`, async () => {
      try {
        await shape.arrange();
        await expect(shape.run()).rejects.toThrow(PROBE_REFUSAL);
        expect(
          (await admissionRow(candidate.studioId)).set_at,
          "the repair must write nothing when the guard cannot police it",
        ).toBeNull();
      } finally {
        await restoreGuard(realDef);
      }
    });
  }

  it("the shipped guard PASSES the probe, and the repair proceeds", async () => {
    await expect(adminQuery(REPAIR_SQL)).resolves.toBeDefined();
    expect((await admissionRow(candidate.studioId)).set_at).not.toBeNull();
  });

  it("an ALWAYS trigger passes even under a replica session", async () => {
    try {
      await setGuardMode("A");
      await expect(repairAsRole("replica")).resolves.toBeDefined();
      expect((await admissionRow(candidate.studioId)).set_at).not.toBeNull();
    } finally {
      await setGuardMode("O");
    }
  });

  it("a WIDER guard that also fires on insert passes, not refused", async () => {
    try {
      await installImposterGuard("before insert or update", "real");
      await expect(adminQuery(REPAIR_SQL)).resolves.toBeDefined();
      expect((await admissionRow(candidate.studioId)).set_at).not.toBeNull();
    } finally {
      await restoreGuard(realDef);
    }
  });

  it("ZERO candidates: no probe runs, and nothing is written", async () => {
    await adminQuery(REPAIR_SQL);
    const { rows: before } = await adminQuery(
      `select count(*)::int as n from public.studios
        where new_client_admission_mode_set_at is null
          and new_client_admission_mode_set_by is null
          and new_client_admission_mode = 'open'`,
    );
    expect(before[0].n, "the suite must be drained for this case to mean anything").toBe(0);

    try {
      await installImposterGuard("before update", "real", "when (false)");
      await expect(
        adminQuery(REPAIR_SQL),
        "with no candidates there is nothing to probe and nothing to guard",
      ).resolves.toBeDefined();
    } finally {
      await restoreGuard(realDef);
    }
  });

  it("the probe leaves NO trace: the guard is byte-identical and no row was written", async () => {
    expect(await guardDef()).toBe(realDef);

    await makeWindowRow(candidate.studioId);
    try {
      await installImposterGuard("before update", "real", "when (false)");
      await expect(adminQuery(REPAIR_SQL)).rejects.toThrow(PROBE_REFUSAL);
    } finally {
      await restoreGuard(realDef);
    }
    expect(
      (await admissionRow(candidate.studioId)).set_at,
      "a probe write must not survive the subtransaction that refused the apply",
    ).toBeNull();
  });
});

describe("the lineage gate refuses a database that is not the census's", () => {
  it("2. an EXACT census lineage passes the gate", async () => {
    expect(await censusPresent()).toBe(CENSUS_IDS.length);
    await expect(adminQuery(REPAIR_SQL)).resolves.toBeDefined();
  });

  it("3. a NON-EMPTY database missing even ONE census id fails closed", async () => {
    const dropped = CENSUS_IDS[CENSUS_IDS.length - 1];
    try {
      await dropCensusMember(dropped);
      expect(await censusPresent()).toBe(CENSUS_IDS.length - 1);

      await expect(adminQuery(REPAIR_SQL)).rejects.toThrow(
        /NOT the 2026-10-01 census lineage/i,
      );
    } finally {
      await installCensusLineage();
    }
    expect(await censusPresent()).toBe(CENSUS_IDS.length);
  });

  it("4. a staging/backup-like legacy row CANNOT be stamped with the lineage absent", async () => {
    const legacyish = await seedStudio("admission-staging-legacy");
    await makeWindowRow(legacyish.studioId);
    const dropped = CENSUS_IDS[0];
    try {
      await dropCensusMember(dropped);
      await expect(adminQuery(REPAIR_SQL)).rejects.toThrow(/census lineage/i);

      expect(
        (await admissionRow(legacyish.studioId)).set_at,
        "a legacy-shaped row must survive an apply attempt on the wrong database",
      ).toBeNull();
    } finally {
      await installCensusLineage();
    }

    await adminQuery(REPAIR_SQL);
    expect(
      (await admissionRow(legacyish.studioId)).set_at,
      "with a valid lineage the same row must be repaired, or test 4 proves nothing",
    ).not.toBeNull();
  });
});

describe("the repair touches NOTHING outside its window", () => {
  it("a CENSUS studio keeps its NULL and its ceremony — and FORWARD-DATING cannot change that", async () => {
    const censusId = CENSUS_IDS[0];

    await makeWindowRow(censusId);

    await adminQuery(
      `update public.studios set created_at = now() + interval '365 days' where id = $1`,
      [censusId],
    );

    await adminQuery(REPAIR_SQL);

    const row = await admissionRow(censusId);
    expect(
      row.set_at,
      "a census member must stay unstamped however its created_at is moved",
    ).toBeNull();

    const control = await seedStudio("admission-non-census");
    await makeWindowRow(control.studioId);
    expect(CENSUS_IDS).not.toContain(control.studioId);
    await adminQuery(REPAIR_SQL);
    expect(
      (await admissionRow(control.studioId)).set_at,
      "a NON-census unstamped system-default row MUST be repaired — otherwise the " +
        "exclusion above proves nothing",
    ).not.toBeNull();

    const { rows } = await adminQuery(
      `select public.effective_new_client_admission($1, true) as mode`,
      [censusId],
    );
    expect(rows[0].mode, "an unstamped census row still answers through the bridge").toBe(
      "waitlist",
    );
  });

  it("an OWNER-STAMPED non-census row is left byte-for-byte alone", async () => {
    const owned = await seedStudio("admission-owner-stamped");
    await asUser(owned.userId, (query) =>
      query("select * from public.set_new_client_admission_mode($1, $2)", [
        owned.studioId,
        "waitlist",
      ]),
    );
    const before = await admissionRow(owned.studioId);
    expect(before.mode).toBe("waitlist");
    expect(before.set_by).toBe(owned.practitionerId);

    await adminQuery(REPAIR_SQL);

    const after = await admissionRow(owned.studioId);
    expect(after.mode, "an owner's choice must survive the repair").toBe("waitlist");
    expect(after.set_at!.getTime()).toBe(before.set_at!.getTime());
    expect(after.set_by).toBe(before.set_by);
  });
});

describe("the repair FAILS CLOSED rather than writing under a wrong model", () => {
  it("refuses to run when an unstamped NON-CENSUS row is not a plain system default", async () => {
    const odd = await seedStudio("admission-anomalous");
    await adminQuery(
      `do $$
       begin
         perform set_config('hone.admission_mode_studio_id', '${odd.studioId}'::uuid::text, true);
         update public.studios
            set new_client_admission_mode        = 'waitlist',
                new_client_admission_mode_set_at = null,
                new_client_admission_mode_set_by = null
          where id = '${odd.studioId}'::uuid;
       end $$;`,
    );

    try {
      await expect(adminQuery(REPAIR_SQL)).rejects.toThrow(
        /do not match the system-default shape|refusing to repair/i,
      );

      const row = await admissionRow(odd.studioId);
      expect(row.set_at).toBeNull();
    } finally {
      await adminQuery(
        `do $$
         begin
           perform set_config('hone.admission_mode_studio_id', '${odd.studioId}'::uuid::text, true);
           update public.studios
              set new_client_admission_mode        = 'open',
                  new_client_admission_mode_set_at = now()
            where id = '${odd.studioId}'::uuid;
         end $$;`,
      );
    }
  });

  it("the repair is available again once the anomaly is gone", async () => {
    await expect(adminQuery(REPAIR_SQL)).resolves.toBeDefined();
  });
});
