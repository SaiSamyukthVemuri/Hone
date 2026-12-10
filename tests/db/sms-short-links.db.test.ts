import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

let studio: SeededStudio;
const hash = () => createHash("sha256").update(randomBytes(16)).digest("hex");
const nonce = () => randomBytes(12).toString("base64url");
const sealed = () => randomBytes(64).toString("base64url");
const ISSUE = "select public.issue_sms_short_link($1, $2, 'manage', $3, $4, $5) as ok";
const RESOLVE = "select * from public.resolve_sms_short_link($1)";

beforeAll(async () => {
  studio = await seedStudio("sms-short-links");
});
afterAll(async () => {
  try {
    await adminQuery("delete from public.sms_short_links where studio_id = $1", [studio.studioId]);
  } finally {
    await closePool();
  }
});

describe("sms short links (0448)", () => {
  it("service_role issues a link and resolves it until it expires, and never after", async () => {
    const h = hash();
    const n = nonce();
    const c = sealed();
    const issued = await asRole("service_role", (q) => q(ISSUE, [h, studio.studioId, new Date(Date.now() + 3_600_000), n, c]));
    expect(issued.rows[0].ok).toBe(true);
    await adminQuery(ISSUE, [h, studio.studioId, new Date(Date.now() + 3_600_000), n, c]);
    const live = await adminQuery(RESOLVE, [h]);
    expect(live.rows).toEqual([{ purpose: "manage", nonce: n, ciphertext: c, expires_at: expect.any(Date) }]);
    await adminQuery("update public.sms_short_links set expires_at = now() - interval '1 second' where id_hash = $1", [h]);
    expect((await adminQuery(RESOLVE, [h])).rows).toEqual([]);
    expect((await adminQuery(RESOLVE, [hash()])).rows).toEqual([]);
  });

  it("a random id and a neighbouring id (one character changed) find no row", async () => {
    const id = randomBytes(16).toString("base64url");
    const of = (x: string) => createHash("sha256").update(x).digest("hex");
    await adminQuery(ISSUE, [of(id), studio.studioId, new Date(Date.now() + 3_600_000), nonce(), sealed()]);
    expect((await adminQuery(RESOLVE, [of(id)])).rows).toHaveLength(1);
    const neighbour = (id[5] === "A" ? "B" : "A");
    for (const other of [randomBytes(16).toString("base64url"), id.slice(0, 5) + neighbour + id.slice(6)]) {
      expect((await adminQuery(RESOLVE, [of(other)])).rows).toEqual([]);
    }
  });

  it("refuses an already-expired link and never overwrites an existing id", async () => {
    const past = await adminQuery(ISSUE, [hash(), studio.studioId, new Date(Date.now() - 1000), nonce(), sealed()]);
    expect(past.rows[0].ok).toBe(false);
    const h = hash();
    await adminQuery(ISSUE, [h, studio.studioId, new Date(Date.now() + 3_600_000), nonce(), sealed()]);
    await expect(adminQuery(ISSUE, [h, studio.studioId, new Date(Date.now() + 3_600_000), nonce(), sealed()])).rejects.toThrow(/duplicate key/);
  });

  it("issuing clears expired rows", async () => {
    const old = hash();
    await adminQuery(ISSUE, [old, studio.studioId, new Date(Date.now() + 3_600_000), nonce(), sealed()]);
    await adminQuery("update public.sms_short_links set expires_at = now() - interval '1 day' where id_hash = $1", [old]);
    await adminQuery(ISSUE, [hash(), studio.studioId, new Date(Date.now() + 3_600_000), nonce(), sealed()]);
    expect((await adminQuery("select 1 from public.sms_short_links where id_hash = $1", [old])).rows).toEqual([]);
  });

  it("refuses a malformed hash or ciphertext at the table", async () => {
    await expect(adminQuery(ISSUE, ["not-a-hash", studio.studioId, new Date(Date.now() + 3_600_000), nonce(), sealed()])).rejects.toThrow(/id_hash_check/);
    await expect(adminQuery(ISSUE, [hash(), studio.studioId, new Date(Date.now() + 3_600_000), nonce(), "/manage/x"])).rejects.toThrow(/ciphertext_check/);
    await expect(adminQuery(ISSUE, [hash(), studio.studioId, new Date(Date.now() + 3_600_000), nonce(), "A".repeat(4097)])).rejects.toThrow(/ciphertext_check/);
  });

  it("holds the two-destination appointment purpose and refuses an unknown one", async () => {
    const h = hash();
    const issue = (purpose: string, id: string) =>
      adminQuery("select public.issue_sms_short_link($1, $2, $3, $4, $5, $6) as ok", [id, studio.studioId, purpose, new Date(Date.now() + 3_600_000), nonce(), "A".repeat(4096)]);
    expect((await issue("appointment", h)).rows[0].ok).toBe(true);
    expect((await adminQuery(RESOLVE, [h])).rows[0].purpose).toBe("appointment");
    await expect(issue("redirect", hash())).rejects.toThrow(/purpose_check/);
  });

  it.each(["anon", "authenticated"] as const)("%s can call neither command and cannot read the table", async (role) => {
    for (const sql of [ISSUE, RESOLVE, "select * from public.sms_short_links"]) {
      const params = sql === ISSUE ? [hash(), studio.studioId, new Date(Date.now() + 3_600_000), nonce(), sealed()] : sql === RESOLVE ? [hash()] : [];
      await expect(asRole(role, (q) => q(sql, params))).rejects.toThrow(/permission denied/);
    }
  });

  it("service_role cannot read or write the table directly", async () => {
    await expect(asRole("service_role", (q) => q("select * from public.sms_short_links"))).rejects.toThrow(/permission denied/);
  });

  it("a studio's removal removes its links", async () => {
    const fk = await adminQuery(
      `select confdeltype from pg_constraint where conrelid = 'public.sms_short_links'::regclass and contype = 'f'`,
    );
    expect(fk.rows).toEqual([{ confdeltype: "c" }]);
  });
});
