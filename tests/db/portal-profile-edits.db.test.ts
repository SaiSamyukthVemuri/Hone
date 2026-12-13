import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

const SIGNATURE = "public.portal_edit_profile(uuid,uuid,uuid,jsonb,jsonb)";
const EMPTY = {
  preferred_name: null, pronouns: null, address: null,
  emergency_contact_name: null, emergency_contact_phone: null,
};

let home: SeededStudio;
let other: SeededStudio;
let session: string;

async function liveSession(studio: SeededStudio, expires = "now() + interval '1 day'") {
  const id = randomUUID();
  await adminQuery(
    `insert into public.client_portal_sessions (id, studio_id, client_id, session_token_hash, expires_at)
     values ($1, $2, $3, $4, ${expires})`,
    [id, studio.studioId, studio.clientId, randomUUID().replace(/-/g, "")],
  );
  return id;
}

async function edit(values: Record<string, unknown>, expected: unknown = EMPTY, target = home, sessionId = session) {
  const result = await asRole("service_role", (query) => query(
    `select public.portal_edit_profile($1, $2, $3, $4::jsonb, $5::jsonb) as outcome`,
    [sessionId, target.studioId, target.clientId, JSON.stringify(expected), JSON.stringify(values)],
  ));
  return result.rows[0].outcome as string;
}

async function stored(studio = home) {
  const { rows } = await adminQuery(
    `select name, preferred_name, pronouns, address, emergency_contact_name, emergency_contact_phone
       from public.clients where id = $1`,
    [studio.clientId],
  );
  return rows[0];
}

beforeAll(async () => {
  home = await seedStudio("portal-profile-home");
  other = await seedStudio("portal-profile-other");
  session = await liveSession(home);
});
afterAll(closePool);

describe("0469 portal_edit_profile", () => {
  it("saves only the editable fields and keeps the name of record", async () => {
    const values = { ...EMPTY, preferred_name: "Lee", pronouns: "they/them", address: "1 Example Road" };
    expect(await edit(values)).toBe("saved");
    expect(await stored()).toMatchObject({ ...values, name: "Client portal-profile-home" });
    await adminQuery(
      `update public.clients set preferred_name = null, pronouns = null, address = null where id = $1`,
      [home.clientId],
    );
  });

  it("answers invalid instead of raising for a preferred name the shape rule refuses", async () => {
    for (const preferred of ["", " Lee", "Lee ", "x".repeat(201)]) {
      expect(await edit({ ...EMPTY, preferred_name: preferred })).toBe("invalid");
    }
    expect(await edit({ ...EMPTY, pronouns: 5 })).toBe("invalid");
    expect(await edit({ preferred_name: "Lee" })).toBe("invalid");
    expect(await stored()).toMatchObject(EMPTY);
  });

  it("answers stale when the record changed since it was read", async () => {
    expect(await edit({ ...EMPTY, preferred_name: "Lee" }, { ...EMPTY, address: "elsewhere" })).toBe("stale");
    expect(await stored()).toMatchObject(EMPTY);
  });

  it("refuses another studio's client, an expired or revoked session", async () => {
    expect(await edit({ ...EMPTY, preferred_name: "Lee" }, EMPTY, other)).toBe("refused");
    const expired = await liveSession(home, "now() - interval '1 minute'");
    expect(await edit({ ...EMPTY, preferred_name: "Lee" }, EMPTY, home, expired)).toBe("refused");
    const revoked = await liveSession(home);
    await adminQuery(`update public.client_portal_sessions set revoked_at = now() where id = $1`, [revoked]);
    expect(await edit({ ...EMPTY, preferred_name: "Lee" }, EMPTY, home, revoked)).toBe("refused");
    expect(await stored()).toMatchObject(EMPTY);
    expect(await stored(other)).toMatchObject(EMPTY);
  });

  it("is callable by service_role only", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      const { rows } = await asRole(role, (query) => query(
        `select has_function_privilege($1, 'execute') as allowed`, [SIGNATURE],
      ));
      expect(rows[0].allowed).toBe(false);
    }
    const { rows } = await adminQuery(
      `select has_function_privilege('public', $1, 'execute') as allowed`, [SIGNATURE],
    );
    expect(rows[0].allowed).toBe(false);
  });
});
