import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { adminQuery, asUser, closePool } from "./helpers/harness";

const S = vi.hoisted(() => ({ studio: "", owner: "", user: "" }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: S.owner, role: "owner" }, studio: { id: S.studio } }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      const keys = Object.keys(args);
      const sql = `public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`;
      const values = keys.map((k) => (k === "p_rules" ? JSON.stringify(args[k]) : args[k]));
      const { rows } = await asUser(S.user, (q) => q(`select * from ${sql} as f`, values));
      return { data: rows[0] && Object.keys(rows[0]).length === 1 ? Object.values(rows[0])[0] : rows, error: null };
    },
  }),
}));
const { saveAgreementAction } = await import("@/app/(app)/settings/team/commissions/actions");

let dov = "";
const users: string[] = [];
const rules = (bps: number) => [{ id: "all", for: { all: true as const }, pay: { type: "percent" as const, bps } }];
const save = (who: string, x: object = {}) => saveAgreementAction({ who, version: 0, from: "2026-01-01", to: null, rules: rules(4000), request: randomUUID(), confirmed: false, first: true, ...x });
const versions = async (who: string) => (await adminQuery(`select version, rules->0->'pay' as pay from public.commission_agreements where studio_id = $1 and practitioner_id = $2 order by version`, [S.studio, who])).rows;

async function studio() {
  S.studio = (await adminQuery(`insert into public.studios (name, slug, owner_email, timezone) values ('Synthetic', $1, 'owner@harness.local', 'America/Toronto') returning id`, [`syn-${randomUUID()}`])).rows[0].id;
  const person = async (name: string, role: string) => {
    const u = randomUUID();
    await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [u, `${u}@harness.local`]);
    users.push(u);
    return [(await adminQuery(`insert into public.practitioners (studio_id, user_id, display_name, email, role) values ($1,$2,$3,$4,$5) returning id`, [S.studio, u, name, `${u}@harness.local`, role])).rows[0].id as string, u];
  };
  [S.owner, S.user] = await person("Ada", "owner");
  [dov] = await person("Dov", "practitioner");
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'commissions' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('commissions', $1) on conflict do nothing`, [S.studio]);
}
beforeAll(studio);
afterAll(closePool);

it("the first rate switches commissions on from the day it starts, and keeps earnings private until the owner shares them", async () => {
  expect(await save(dov, { first: false })).toEqual({ ok: false, error: "Turn on commissions first." });
  expect(await save(dov)).toEqual({ ok: true });
  expect((await adminQuery(`select enabled, tracks_from::text, period_kind, practitioner_access from public.commission_settings where studio_id = $1`, [S.studio])).rows).toEqual([{ enabled: true, tracks_from: "2026-01-01", period_kind: "month", practitioner_access: false }]);
  expect(await versions(dov)).toEqual([{ version: 1, pay: { type: "percent", bps: 4000 } }]);
});

it("works when the first rate is for the owner, who starts with none", async () => {
  await studio();
  expect(await save(S.owner)).toEqual({ ok: true });
  expect((await versions(S.owner)).at(-1)?.pay).toEqual({ type: "percent", bps: 4000 });
});

it("refuses a rate above 100% without switching anything on", async () => {
  await studio();
  expect(await save(dov, { rules: rules(12000) })).toEqual({ ok: false, error: "A rate must be between 0% and 100%." });
  expect((await adminQuery(`select 1 from public.commission_settings where studio_id = $1`, [S.studio])).rowCount).toBe(0);
});
