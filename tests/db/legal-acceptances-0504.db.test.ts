import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client, type QueryResult } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveLocalDbUrl } from "./helpers/harness";

// 0504: the register of legal document versions and the append-only acceptance ledger.
// Both tables refuse DELETE and TRUNCATE, so nothing written here could be cleaned up: every case runs in a transaction
// that is rolled back, and a version registered here never becomes current for any other test file.

type Q = (text: string, params?: unknown[]) => Promise<QueryResult>;
type ApiRole = "anon" | "authenticated" | "service_role";

const SEED = "2026-05-22";
const MIGRATION = readFileSync("supabase/migrations/0504_legal_acceptances.sql", "utf8");
const BACKFILL = MIGRATION.slice(
  MIGRATION.indexOf("-- LEGACY BACKFILL BEGIN"),
  MIGRATION.indexOf("-- LEGACY BACKFILL END"),
);
const ROLLBACK = readFileSync("supabase/rollbacks/0504_legal_acceptances.down.sql", "utf8");
const ROLLBACK_GUARD = ROLLBACK.slice(
  ROLLBACK.indexOf("-- ROLLBACK GUARD BEGIN"),
  ROLLBACK.indexOf("-- ROLLBACK GUARD END"),
);
const RECORD = "select public.record_legal_acceptance($1, $2, $3, $4, $5, $6, $7, $8)";
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

let db: Client;
beforeAll(async () => {
  db = new Client({ connectionString: resolveLocalDbUrl() });
  await db.connect();
});
afterAll(async () => {
  await db?.end();
});

async function rolledBack(fn: (q: Q) => Promise<void>): Promise<void> {
  await db.query("begin");
  try {
    await fn((text, params = []) => db.query(text, params));
  } finally {
    await db.query("rollback");
  }
}

async function sqlstate(q: Q, text: string, params: unknown[] = []): Promise<string | undefined> {
  await q("savepoint probe");
  try {
    await q(text, params);
    await q("release savepoint probe");
    return undefined;
  } catch (error) {
    await q("rollback to savepoint probe");
    return (error as { code?: string }).code;
  }
}

async function actAs(q: Q, role: ApiRole, sub: string | null = null): Promise<void> {
  await q(`set local role ${role}`);
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(sub ? { sub, role } : { role })]);
}
const actAsOwner = (q: Q) => q("reset role");

const currentVersions = (q: Q) =>
  q("select public.current_terms_version() as terms, public.current_privacy_version() as privacy").then((r) => r.rows[0]);

async function registerVersion(
  q: Q,
  document: "terms" | "privacy",
  version: string,
  effectiveAt: string,
  extra: { material?: boolean; noticeStartsAt?: string | null; hash?: string | null } = {},
): Promise<void> {
  await q(
    `insert into public.legal_document_versions (document, version, text_sha256, material, notice_starts_at, effective_at)
     values ($1, $2, $3, $4, ${extra.noticeStartsAt ?? "null"}, ${effectiveAt})`,
    [document, version, extra.hash === undefined ? sha(`${document} ${version}`) : extra.hash, extra.material ?? false],
  );
}

async function seedUser(q: Q): Promise<string> {
  const id = randomUUID();
  await q("insert into auth.users (id, email) values ($1, $2)", [id, `legal-${id.slice(0, 8)}@harness.local`]);
  return id;
}

async function seedStudio(q: Q): Promise<string> {
  const id = randomUUID();
  await q("insert into public.studios (id, name, owner_email) values ($1, 'Legal harness', 'legal@harness.local')", [id]);
  return id;
}

type Legacy = { termsVersion?: string | null; termsAt?: string | null; privacyVersion?: string | null; privacyAt?: string | null };
async function seedPractitioner(q: Q, studioId: string, userId: string | null, legacy: Legacy = {}): Promise<void> {
  await q(
    `insert into public.practitioners
       (studio_id, user_id, display_name, email, role, active, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at)
     values ($1, $2, 'Legal practitioner', $3, 'practitioner', $4, $5, $6, $7, $8)`,
    [studioId, userId, `p-${randomUUID().slice(0, 8)}@harness.local`, userId !== null,
      legacy.termsVersion ?? null, legacy.termsAt ?? null, legacy.privacyVersion ?? null, legacy.privacyAt ?? null],
  );
}

async function seedReceptionist(q: Q, studioId: string, userId: string, legacy: Legacy = {}): Promise<void> {
  await q(
    `insert into public.studio_receptionists
       (studio_id, user_id, display_name, email, active, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at)
     values ($1, $2, 'Legal desk', $3, true, $4, $5, $6, $7)`,
    [studioId, userId, `r-${userId.slice(0, 8)}@harness.local`,
      legacy.termsVersion ?? null, legacy.termsAt ?? null, legacy.privacyVersion ?? null, legacy.privacyAt ?? null],
  );
}

const ledger = (q: Q, userId: string) =>
  q(
    `select document, version, context, studio_id, signup_attempt_id, ip_hash, user_agent_hash,
            accepted_at = now() as accepted_now, accepted_at
       from public.legal_acceptances where user_id = $1 order by seq`,
    [userId],
  ).then((r) => r.rows);

const reacceptance = (q: Q) =>
  q("select document, required_version, accepted_version from public.legal_reacceptance_required() order by document").then(
    (r) => r.rows,
  );

describe("0504 register: which version of each document is current", () => {
  it("seeds terms and privacy at 2026-05-22, without a text hash, and both are current", async () => {
    await rolledBack(async (q) => {
      const seed = await q(
        `select document, text_sha256, material, notice_starts_at, effective_at
           from public.legal_document_versions where version = $1 order by document`,
        [SEED],
      );
      expect(seed.rows).toEqual([
        { document: "privacy", text_sha256: null, material: false, notice_starts_at: null, effective_at: new Date("2026-05-22T00:00:00Z") },
        { document: "terms", text_sha256: null, material: false, notice_starts_at: null, effective_at: new Date("2026-05-22T00:00:00Z") },
      ]);
      expect(await currentVersions(q)).toEqual({ terms: SEED, privacy: SEED });
    });
  });

  it("a newer version becomes current once its effective_at has passed, and not before", async () => {
    await rolledBack(async (q) => {
      await registerVersion(q, "terms", "2026-12-31", "now() + interval '1 day'");
      expect(await currentVersions(q)).toEqual({ terms: SEED, privacy: SEED });

      await registerVersion(q, "terms", "2026-12-17", "now()");
      expect(await currentVersions(q)).toEqual({ terms: "2026-12-17", privacy: SEED });

      await registerVersion(q, "terms", "2026-12-16", "now() - interval '1 hour'");
      expect(await currentVersions(q), "the latest effective_at wins, not the latest registered").toEqual({
        terms: "2026-12-17",
        privacy: SEED,
      });
    });
  });

  it("a material version needs notice starting at least 30 days before it takes effect", async () => {
    await rolledBack(async (q) => {
      const material = (version: string, notice: string | null, effective: string) =>
        sqlstate(
          q,
          `insert into public.legal_document_versions (document, version, text_sha256, material, notice_starts_at, effective_at)
           values ('terms', $1, $2, true, ${notice ?? "null"}, ${effective})`,
          [version, sha(version)],
        );
      expect(await material("2027-01-01", null, "now() + interval '60 days'")).toBe("23514");
      expect(await material("2027-01-02", "now()", "now() + interval '30 days' - interval '1 second'")).toBe("23514");
      expect(await material("2027-01-03", "now() + interval '40 days'", "now() + interval '31 days'")).toBe("23514");
      expect(await material("2027-01-04", "now()", "now() + interval '30 days'")).toBeUndefined();
      expect(
        await sqlstate(
          q,
          `insert into public.legal_document_versions (document, version, text_sha256, material, effective_at)
           values ('terms', '2027-01-05', $1, false, now() + interval '1 day')`,
          [sha("2027-01-05")],
        ),
        "a non-material version needs no notice",
      ).toBeUndefined();
    });
  });

  it("only the 2026-05-22 seed may omit the text hash, and every field keeps its shape", async () => {
    await rolledBack(async (q) => {
      const insert = (document: string, version: string, hash: string | null, effective = "now() + interval '2 days'") =>
        sqlstate(
          q,
          `insert into public.legal_document_versions (document, version, text_sha256, material, effective_at)
           values ($1, $2, $3, false, ${effective})`,
          [document, version, hash],
        );
      expect(await insert("terms", "2027-02-01", null)).toBe("23514");
      expect(await insert("terms", "2027-02-01", sha("x").toUpperCase())).toBe("23514");
      expect(await insert("terms", "2027-2-1", sha("x"))).toBe("23514");
      expect(await insert("cookies", "2027-02-01", sha("x"))).toBe("23514");
      expect(await insert("terms", "2027-02-01", sha("x"))).toBeUndefined();
      expect(await insert("terms", "2027-02-02", sha("y")), "two versions cannot take effect at the same instant").toBe("23505");
    });
  });
});

describe("0504 append-only: no role rewrites the register or the ledger", () => {
  it("UPDATE, DELETE and TRUNCATE are refused even for the table owner", async () => {
    await rolledBack(async (q) => {
      const userId = randomUUID();
      await q(
        `insert into public.legal_acceptances (user_id, document, version, context) values ($1, 'terms', $2, 'reacceptance')`,
        [userId, SEED],
      );
      for (const statement of [
        "update public.legal_document_versions set material = true where version = '2026-05-22'",
        "delete from public.legal_document_versions where version = '2026-05-22'",
        "truncate public.legal_document_versions cascade",
        `update public.legal_acceptances set version = '2026-05-22' where user_id = '${userId}'`,
        `delete from public.legal_acceptances where user_id = '${userId}'`,
        "truncate public.legal_acceptances",
      ]) {
        expect(await sqlstate(q, statement), statement).toBe("42501");
      }
      expect((await ledger(q, userId)).length).toBe(1);
    });
  });

  it("anon, authenticated and service_role cannot insert into either table", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await rolledBack(async (q) => {
        const userId = randomUUID();
        await actAs(q, role, role === "authenticated" ? userId : null);
        const acceptance = await sqlstate(
          q,
          `insert into public.legal_acceptances (user_id, document, version, context) values ($1, 'terms', $2, 'reacceptance')`,
          [userId, SEED],
        );
        const version = await sqlstate(
          q,
          `insert into public.legal_document_versions (document, version, text_sha256, material, effective_at)
           values ('terms', '2027-03-01', $1, false, now())`,
          [sha("2027-03-01")],
        );
        expect({ role, acceptance, version }).toEqual({ role, acceptance: "42501", version: "42501" });
      });
    }
  });
});

describe("0504 record_legal_acceptance", () => {
  it("records both documents at the current versions and stamps the legacy columns in that studio only", async () => {
    await rolledBack(async (q) => {
      const [studio, otherStudio] = [await seedStudio(q), await seedStudio(q)];
      const [practitioner, desk] = [await seedUser(q), await seedUser(q)];
      await seedPractitioner(q, studio, practitioner);
      await seedPractitioner(q, otherStudio, practitioner);
      await seedReceptionist(q, studio, desk);
      const [ip, ua] = [sha("203.0.113.9"), sha("Mozilla/5.0")];

      await actAs(q, "service_role");
      await q(RECORD, [practitioner, studio, null, "invitation", SEED, SEED, ip, ua]);
      await q(RECORD, [desk, studio, null, "receptionist_invitation", SEED, SEED, null, null]);
      await actAsOwner(q);

      const row = (document: string, context: string, ipHash: string | null, uaHash: string | null) => ({
        document,
        version: SEED,
        context,
        studio_id: studio,
        signup_attempt_id: null,
        ip_hash: ipHash,
        user_agent_hash: uaHash,
        accepted_now: true,
        accepted_at: expect.any(Date),
      });
      expect(await ledger(q, practitioner)).toEqual([row("terms", "invitation", ip, ua), row("privacy", "invitation", ip, ua)]);
      expect(await ledger(q, desk)).toEqual([
        row("terms", "receptionist_invitation", null, null),
        row("privacy", "receptionist_invitation", null, null),
      ]);

      const legacy = await q(
        `select 'practitioner' as kind, studio_id = $1 as in_studio, terms_version, privacy_version,
                terms_accepted_at = now() as terms_now, privacy_accepted_at = now() as privacy_now
           from public.practitioners where user_id = $2
         union all
         select 'desk', studio_id = $1, terms_version, privacy_version, terms_accepted_at = now(), privacy_accepted_at = now()
           from public.studio_receptionists where user_id = $3
         order by 1, 2`,
        [studio, practitioner, desk],
      );
      expect(legacy.rows).toEqual([
        { kind: "desk", in_studio: true, terms_version: SEED, privacy_version: SEED, terms_now: true, privacy_now: true },
        { kind: "practitioner", in_studio: false, terms_version: null, privacy_version: null, terms_now: null, privacy_now: null },
        { kind: "practitioner", in_studio: true, terms_version: SEED, privacy_version: SEED, terms_now: true, privacy_now: true },
      ]);
    });
  });

  it("a paid signup is recorded against its attempt before any studio exists", async () => {
    await rolledBack(async (q) => {
      const [userId, attempt] = [randomUUID(), randomUUID()];
      await q(RECORD, [userId, null, attempt, "paid_signup", SEED, SEED, null, null]);
      const rows = await ledger(q, userId);
      expect(rows.map((r) => [r.document, r.context, r.studio_id, r.signup_attempt_id])).toEqual([
        ["terms", "paid_signup", null, attempt],
        ["privacy", "paid_signup", null, attempt],
      ]);
    });
  });

  it("refuses a version that is not current, a forged legacy row, a missing user and malformed evidence", async () => {
    await rolledBack(async (q) => {
      const [userId, studio] = [randomUUID(), randomUUID()];
      await registerVersion(q, "terms", "2026-12-31", "now() + interval '1 day'");
      const call = (args: unknown[]) => sqlstate(q, RECORD, args);

      expect(await call([userId, studio, null, "invitation", "2026-05-21", SEED, null, null])).toBe("HN504");
      expect(await call([userId, studio, null, "invitation", SEED, null, null, null])).toBe("HN504");
      expect(await call([userId, studio, null, "invitation", "2026-12-31", SEED, null, null]), "not effective yet").toBe("HN504");
      expect(await call([userId, studio, null, "legacy_column", SEED, SEED, null, null])).toBe("22023");
      expect(await call([userId, studio, null, "signup", SEED, SEED, null, null])).toBe("22023");
      expect(await call([null, studio, null, "invitation", SEED, SEED, null, null])).toBe("22023");
      expect(await call([userId, studio, null, "invitation", SEED, SEED, "203.0.113.9", null])).toBe("23514");
      expect(await call([userId, null, null, "paid_signup", SEED, SEED, null, null]), "a paid signup names its attempt").toBe("23514");
      expect(await call([userId, null, null, "invitation", SEED, SEED, null, null]), "an invitation names its studio").toBe("23514");
      expect(await ledger(q, userId)).toEqual([]);
    });
  });
});

describe("0504 legal_reacceptance_required", () => {
  it("lists, for the caller only, each document whose latest accepted version is not current", async () => {
    await rolledBack(async (q) => {
      const [early, late, never] = [randomUUID(), randomUUID(), randomUUID()];
      await q(RECORD, [early, null, null, "reacceptance", SEED, SEED, null, null]);
      await q(RECORD, [late, null, null, "reacceptance", SEED, SEED, null, null]);

      const asCaller = async (userId: string | null) => {
        await actAs(q, "authenticated", userId);
        const rows = await reacceptance(q);
        await actAsOwner(q);
        return rows;
      };
      expect(await asCaller(early)).toEqual([]);

      await registerVersion(q, "terms", "2026-12-17", "now()");
      const termsStale = { document: "terms", required_version: "2026-12-17", accepted_version: SEED };
      expect(await asCaller(early)).toEqual([termsStale]);
      expect(await asCaller(never)).toEqual([
        { document: "privacy", required_version: SEED, accepted_version: null },
        { document: "terms", required_version: "2026-12-17", accepted_version: null },
      ]);

      await q(RECORD, [early, null, null, "reacceptance", "2026-12-17", SEED, null, null]);
      expect(await asCaller(early)).toEqual([]);
      expect(await asCaller(late), "another user's acceptance does not answer for this one").toEqual([termsStale]);
      expect(await asCaller(null), "no signed-in user, no rows").toEqual([]);
    });
  });

  it("a signed-in user reads only their own acceptances from the ledger", async () => {
    await rolledBack(async (q) => {
      const [mine, theirs] = [randomUUID(), randomUUID()];
      await q(RECORD, [mine, null, null, "reacceptance", SEED, SEED, null, null]);
      await q(RECORD, [theirs, null, null, "reacceptance", SEED, SEED, null, null]);
      await actAs(q, "authenticated", mine);
      const seen = await q("select distinct user_id from public.legal_acceptances where user_id = any($1)", [[mine, theirs]]);
      expect(seen.rows).toEqual([{ user_id: mine }]);
    });
  });
});

describe("0504 grants", () => {
  const recordAs = (role: ApiRole) =>
    rolledBack(async (q) => {
      const userId = randomUUID();
      await actAs(q, role, role === "authenticated" ? userId : null);
      const code = await sqlstate(q, RECORD, [userId, null, null, "reacceptance", SEED, SEED, null, null]);
      expect({ role, code }).toEqual({ role, code: role === "service_role" ? undefined : "42501" });
    });
  const reacceptanceAs = (role: ApiRole) =>
    rolledBack(async (q) => {
      await actAs(q, role, role === "authenticated" ? randomUUID() : null);
      const code = await sqlstate(q, "select * from public.legal_reacceptance_required()");
      expect({ role, code }).toEqual({ role, code: role === "authenticated" ? undefined : "42501" });
    });

  it("only service_role can call record_legal_acceptance", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) await recordAs(role);
  });

  it("only authenticated can call legal_reacceptance_required", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) await reacceptanceAs(role);
  });

  it("anyone can read the published versions; the version functions keep their 0141 grants", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await rolledBack(async (q) => {
        await actAs(q, role, role === "authenticated" ? randomUUID() : null);
        const seed = await q("select document from public.legal_document_versions where version = $1 order by document", [SEED]);
        const current = await sqlstate(q, "select public.current_terms_version(), public.current_privacy_version()");
        expect({ role, documents: seed.rows.map((r) => r.document), current }).toEqual({
          role,
          documents: ["privacy", "terms"],
          current: role === "service_role" ? undefined : "42501",
        });
      });
    }
  });
});

// Other suites leave legacy rows in the shared database, some naming versions that were never registered (for example
// invitation-reconciliation's stale 2025-01-01). The preflight rightly refuses those, so the happy path clears them inside
// its own rolled-back transaction.
async function clearUnregisteredLegacyVersions(q: Q): Promise<void> {
  for (const table of ["practitioners", "studio_receptionists"]) {
    for (const document of ["terms", "privacy"]) {
      await q(
        `update public.${table} m set ${document}_version = null
          where ${document}_version is not null
            and not exists (select 1 from public.legal_document_versions v
                             where v.document = '${document}' and v.version = m.${document}_version)`,
      );
    }
  }
}

describe("0504 legacy backfill", () => {
  it("writes one legacy_column row per linked (version, accepted_at) pair, and a second run adds nothing", async () => {
    await rolledBack(async (q) => {
      await clearUnregisteredLegacyVersions(q);
      const studio = await seedStudio(q);
      const [both, termsOnly, desk] = [await seedUser(q), await seedUser(q), await seedUser(q)];
      await seedPractitioner(q, studio, both, {
        termsVersion: SEED, termsAt: "2026-06-01T10:00:00Z", privacyVersion: SEED, privacyAt: "2026-06-01T10:00:05Z",
      });
      await seedPractitioner(q, studio, termsOnly, { termsVersion: SEED, termsAt: "2026-06-02T00:00:00Z", privacyVersion: SEED });
      await seedPractitioner(q, studio, null, { termsVersion: SEED, termsAt: "2026-06-03T00:00:00Z", privacyVersion: SEED, privacyAt: "2026-06-03T00:00:00Z" });
      await seedReceptionist(q, studio, desk, { privacyVersion: SEED, privacyAt: "2026-07-01T00:00:00Z" });

      await q(BACKFILL);
      const fixtureRows = () =>
        q(
          `select user_id, studio_id, document, version, context, accepted_at
             from public.legal_acceptances where studio_id = $1 order by accepted_at, document`,
          [studio],
        ).then((r) => r.rows);
      const legacy = (userId: string, document: string, at: string) => ({
        user_id: userId, studio_id: studio, document, version: SEED, context: "legacy_column", accepted_at: new Date(at),
      });
      const expected = [
        legacy(both, "terms", "2026-06-01T10:00:00Z"),
        legacy(both, "privacy", "2026-06-01T10:00:05Z"),
        legacy(termsOnly, "terms", "2026-06-02T00:00:00Z"),
        legacy(desk, "privacy", "2026-07-01T00:00:00Z"),
      ];
      expect(await fixtureRows()).toEqual(expected);

      const total = async () => Number((await q("select count(*) from public.legal_acceptances")).rows[0].count);
      const before = await total();
      await q(BACKFILL);
      expect(await total()).toBe(before);
      expect(await fixtureRows()).toEqual(expected);
    });
  });

  it("stops on a legacy version that is not registered, naming it", async () => {
    await rolledBack(async (q) => {
      const studio = await seedStudio(q);
      await seedPractitioner(q, studio, await seedUser(q), { termsVersion: "2001-02-03", termsAt: "2026-06-01T00:00:00Z" });
      const error = await q(BACKFILL).then(
        () => null,
        (e: { code?: string; message?: string }) => e,
      );
      expect(error?.code).toBe("23503");
      expect(error?.message).toContain("terms 2001-02-03");
    });
  });
});

describe("0504 rollback guard", () => {
  it("no acceptance can be recorded between the rollback's refusal check and its drops", async () => {
    const writer = new Client({ connectionString: resolveLocalDbUrl() });
    await writer.connect();
    const record = async () => {
      await writer.query("begin");
      try {
        await writer.query("set local lock_timeout = '300ms'");
        await writer.query("set local role service_role");
        return await writer
          .query(RECORD, [randomUUID(), null, randomUUID(), "paid_signup", SEED, SEED, null, null])
          .then(() => null, (e: { code?: string }) => e.code ?? "unknown");
      } finally {
        await writer.query("rollback");
      }
    };
    try {
      await rolledBack(async (q) => {
        await q(ROLLBACK_GUARD);
        expect(await record(), "a writer waits for the rollback's lock").toBe("55P03");
      });
      expect(await record(), "the same call succeeds once the rollback is gone").toBeNull();
    } finally {
      await writer.end();
    }
  });
});
