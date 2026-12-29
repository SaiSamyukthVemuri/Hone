import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV } from "@/e2e/helpers/local-env";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { planContractPublication } from "@/lib/machines/contract-publication";
import { CANON_COLUMNS, CANON_EXCLUDED, canonNormalize, canonToInput, type CanonInput } from "@/lib/machines/multiplex-convert-canon";
import { adminQuery, adminTx, closePool, seedSession, seedStudio, userQuery, type SeededStudio } from "@/tests/db/helpers/harness";
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));
const race = vi.hoisted(() => ({ before: null as null | (() => Promise<void>), real: null as null | ((i: unknown) => Promise<unknown>) }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", async (orig) => {
  const m = await orig<Record<string, unknown>>();
  race.real = m.recordSetupSubmissionAction as never;
  return { ...m, recordSetupSubmissionAction: async (i: unknown) => { const h = race.before; race.before = null; if (h) await h(); return (m.recordSetupSubmissionAction as (x: unknown) => Promise<unknown>)(i); } };
});
const upd = vi.hoisted(() => ({ afterCreate: null as null | (() => Promise<void>), before: null as null | (() => Promise<void>), real: null as null | ((i: unknown) => Promise<unknown>) }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => {
  const m = await orig<Record<string, unknown>>();
  upd.real = m.updateTreatmentAreaWithEntryAction as never;
  const mk = m.createTreatmentAreaWithEntryAction as (x: unknown) => Promise<unknown>;
  return { ...m, createTreatmentAreaWithEntryAction: async (i: unknown) => { const out = await mk(i); const h = upd.afterCreate; upd.afterCreate = null; if (h) await h(); return out; }, updateTreatmentAreaWithEntryAction: async (i: unknown) => { const h = upd.before; upd.before = null; if (h) await h(); return (m.updateTreatmentAreaWithEntryAction as (x: unknown) => Promise<unknown>)(i); } };
});
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
const wire = vi.hoisted(() => ({ beforeRetire: null as null | (() => Promise<void>) }));
vi.mock("@/lib/supabase/server", async () => {
  const { createServerClient: make } = await import("@supabase/ssr");
  const hooked: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/rest\/v1\/rpc\/(soft_delete_session_block|retire_multiplex_legacy_area)\b/.test(url) && wire.beforeRetire) {
      const h = wire.beforeRetire;
      wire.beforeRetire = null;
      await h();
    }
    return fetch(input, init);
  };
  const client = () =>
    make(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      global: { fetch: hooked },
      cookies: {
        getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
        setAll: (list: Array<{ name: string; value: string }>) => list.forEach(({ name, value }) => jar.set(name, value)),
      },
    });
  return { createClient: async () => client() };
});
const PUR = "dectro-apilus:xcell-pur";
const SENTINEL = "unspecified:xcell-pur";
const PROBE = "sterex-gold-two-piece-f3-short";
let studio: SeededStudio;
let sessionId = "";
let purPublished = false;
let loginEmail = "";
let loginPassword = "";
let ownerUserId = "";
let purContract: ReturnType<typeof planContractPublication>["publish"][number] | null = null;
async function signIn() {
  jar.clear();
  const token = await fetch(`${E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email: loginEmail, password: loginPassword }) });
  if (!token.ok) throw new Error(`local sign-in failed: ${token.status}`);
  const s = (await token.json()) as { access_token: string; refresh_token: string };
  const writer = createServerClient(E2E_SUPABASE_URL, ANON, {
    cookies: { getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })), setAll: (l: Array<{ name: string; value: string }>) => l.forEach(({ name, value }) => jar.set(name, value)) },
  });
  await writer.auth.setSession({ access_token: s.access_token, refresh_token: s.refresh_token });
}
beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  const plan = planContractPublication(MACHINE_CATALOGUE);
  const c = plan.publish.find((p) => p.p_machine_profile_id === PUR && p.p_mode_key === "multiplex");
  if (!c) throw new Error("the shipped catalogue no longer publishes xCell Pur MultiPlex");
  purContract = c;
  await adminQuery("select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)", [c.p_machine_profile_id, c.p_machine_profile_version, c.p_mode_key, c.p_channels_max, c.p_requires_installed_option, JSON.stringify(c.p_fields)]);
  purPublished = true;
  studio = await seedStudio(`canon-${randomUUID().slice(0, 6)}`);
  loginEmail = `canon-${randomUUID().slice(0, 8)}@harness.local`;
  loginPassword = `Pw-${randomUUID()}`;
  const created = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, { method: "POST", headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ email: loginEmail, password: loginPassword, email_confirm: true }) });
  if (!created.ok) throw new Error(`local GoTrue createUser failed: ${created.status}`);
  const authUser = (await created.json()) as { id: string };
  ownerUserId = authUser.id;
  await adminQuery(`insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active) values ($1,$2,$3,'Fixture Owner',$4,'owner',true)`, [randomUUID(), studio.studioId, authUser.id, loginEmail]);
  ({ sessionId } = await seedSession(studio));
}, 120_000);
afterAll(async () => {
  try {
    if (purPublished) {
      await adminTx(async (q) => {
        await q(`set local session_replication_role = replica`);
        await q(`delete from public.machine_profile_field_contract where machine_profile_id=$1`, [PUR]);
        await q(`delete from public.machine_profile_mode_contract where machine_profile_id=$1`, [PUR]);
      });
    }
  } finally {
    await closePool();
  }
});
type Form = { shared: Record<string, unknown>; readings: Array<{ stageKey: string | null; fieldKey: string; value: { kind: "value"; value: number } | { kind: "text"; value: string } | { kind: "absent"; reason: string } }> };
const num = (stageKey: string | null, fieldKey: string, value: number) => ({ stageKey, fieldKey, value: { kind: "value" as const, value } });
const EL = num(null, "displayed_el", 12);
const REQUIRED = [EL, num("slow_thermolysis", "slow_thermolysis_duration", 1.85), num("slow_thermolysis", "slow_thermolysis_intensity", 30), num("snap", "snap_duration", 0.033), num("snap", "snap_intensity", 60), num("snap", "snap_count", 3)];
const base = (): Form => ({
  shared: { minutesPerformed: 20, probeOptionKey: PROBE, probeLotNumber: "LOT-CANON-1", probeLotConfirmed: true, toleranceRating: 3, areas: [{ area: "Chin", laterality: "left" }], readings: { hairsTreated: 12, comments: "note", observationChips: ["Fine hair"] } },
  readings: REQUIRED,
});
const withShared = (over: Record<string, unknown>): Form => ({ ...base(), shared: { ...base().shared, ...over } });
const withReadings = (readings: Form["readings"]): Form => ({ ...base(), readings });
const variants: Array<[string, Form]> = [
  ["base", base()],
  ["numbing notes empty, status used", withShared({ numbingStatus: "used", numbingNotes: "" })],
  ["numbing notes whitespace, status used", withShared({ numbingStatus: "used", numbingNotes: "   " })],
  ["numbing notes text, status used", withShared({ numbingStatus: "used", numbingNotes: " cream " })],
  ["numbing notes text, status none", withShared({ numbingStatus: "none", numbingNotes: "cream" })],
  ["reaction type + whitespace notes", withShared({ reactionType: "mild_redness", reactionNotes: "  " })],
  ["reaction notes text", withShared({ reactionType: "mild_redness", reactionNotes: " red " })],
  ["caution note implies the flag", withShared({ cautionForNextSession: false, cautionNote: " hot " })],
  ["caution flag without a note", withShared({ cautionForNextSession: true, cautionNote: "" })],
  ["lot whitespace", withShared({ probeLotNumber: "   ", probeLotConfirmed: true })],
  ["lot padded", withShared({ probeLotNumber: " LOT-PAD " })],
  ["comments whitespace", withShared({ readings: { hairsTreated: 5, comments: "   ", observationChips: [] } })],
  ["chips duplicated and reordered", withShared({ readings: { hairsTreated: 5, comments: "c", observationChips: ["Fine hair", "Fine hair"] } })],
  ["two areas, reordered", withShared({ areas: [{ area: "Lip", laterality: "right" }, { area: "Chin", laterality: "left" }] })],
  ["readings: a decimal with fewer places than the stored scale", withReadings([...REQUIRED.filter((r) => r.fieldKey !== "snap_duration"), num("snap", "snap_duration", 0.03)])],
  ["readings: whole number as a decimal", withReadings([...REQUIRED.filter((r) => r.fieldKey !== "snap_count"), num("snap", "snap_count", 3.0)])],
  ["readings: a reasoned absence only", withReadings([...REQUIRED, { stageKey: "snap", fieldKey: "snap_interval", value: { kind: "absent", reason: "not-recorded" } }])],
];
async function snapshot(areaId: string) {
  const [b, e, c, r, k] = await Promise.all([
    adminQuery(`select updated_at from public.session_blocks where id=$1`, [areaId]),
    adminQuery(`select count(*)::int n from public.electrolysis_entries where block_id=$1`, [areaId]),
    adminQuery(`select count(*)::int n from public.treatment_setup_captures where session_block_id=$1`, [areaId]),
    adminQuery(`select count(*)::int n from public.treatment_setup_readings where session_block_id=$1`, [areaId]),
    adminQuery(`select count(*)::int n from public.treatment_area_create_claims where session_id=$1`, [sessionId]),
  ]);
  return JSON.stringify([b.rows[0].updated_at, e.rows[0].n, c.rows[0].n, r.rows[0].n, k.rows[0].n]);
}
async function readBack(areaId: string): Promise<CanonInput> {
  const [{ rows: [b] }, { rows: areas }, { rows: [en] }, { rows: rd }] = await Promise.all([
    adminQuery(`select * from public.session_blocks where id=$1`, [areaId]),
    adminQuery(`select area, laterality from public.session_block_areas where session_block_id=$1 order by display_order`, [areaId]),
    adminQuery(`select hairs_treated, comments, observation_chips from public.electrolysis_entries where block_id=$1 and deleted_at is null order by created_at limit 1`, [areaId]),
    adminQuery(`select stage_key, field_key, value_numeric, value_text, absence_reason, revision from public.treatment_setup_readings where session_block_id=$1 order by revision desc`, [areaId]),
  ]);
  const top = rd.length ? Math.max(...rd.map((r) => Number(r.revision))) : 0;
  return {
    minutesPerformed: b.minutes_performed, probeOptionKey: b.probe_key, probeLotNumber: b.probe_lot_number, probeLotConfirmed: b.probe_lot_confirmed, probeInventoryItemId: b.probe_inventory_item_id,
    toleranceRating: b.tolerance_rating, reactionType: b.reaction_type, reactionNotes: b.reaction_notes, cautionForNextSession: b.caution_for_next_session, cautionNote: b.caution_note,
    numbingStatus: b.numbing_status, numbingNotes: b.numbing_notes,
    areas: areas.map((a) => ({ area: a.area, laterality: a.laterality })),
    hairsTreated: en?.hairs_treated ?? null, comments: en?.comments ?? null, observationChips: en?.observation_chips ?? [],
    readings: rd.filter((r) => Number(r.revision) === top).map((r) => ({
      stageKey: r.stage_key ?? null, fieldKey: r.field_key,
      value: r.absence_reason ? { kind: "absent" as const, reason: r.absence_reason } : r.value_text != null ? { kind: "text" as const, value: r.value_text } : { kind: "value" as const, value: Number(r.value_numeric) },
    })),
  } as CanonInput;
}
const passIds = new Map<string, string[]>();
async function legacyArea(): Promise<string> {
  const id = randomUUID();
  const { rows: [{ n }] } = await adminQuery(`select coalesce(max(sort_order),0)::int n from public.session_blocks where session_id=$1`, [sessionId]);
  await adminQuery(
    `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, mode, apilus_modality, energy_level, machine_frequency, probe_key, probe_brand, probe_material, probe_piece_type, probe_shank, probe_size_value, probe_length, probe_label)
     values ($1,$2,$3,$4,'Chin','left','thermo','Picoflash',10,'13.56 MHz',$5,'Sterex','Gold','Two-piece','F','3','Short','Sterex · Gold · Two-piece · F3 Short')`,
    [id, studio.studioId, sessionId, n + 1, PROBE],
  );
  await adminQuery(`insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order) values ($1,$2,$3,'Chin','left',0)`, [randomUUID(), studio.studioId, id]);
  const entryId = randomUUID();
  await adminQuery(`insert into public.electrolysis_entries (id, session_id, block_id, area, areas, mode, thermolysis_intensity_percent, thermolysis_duration_seconds) values ($1,$2,$3,'Chin',array['Chin']::text[],'thermo',40,3)`, [entryId, sessionId, id]);
  passIds.set(id, [entryId]);
  return id;
}
async function holdRetire(areaId: string) {
  const fn = `canon_hold_${randomUUID().slice(0, 8)}`;
  await adminQuery(`create function public.${fn}() returns trigger language plpgsql as $$ begin if new.id = '${areaId}' and new.deleted_at is not null and old.deleted_at is null then raise exception 'canon-test: retire refused'; end if; return new; end $$`);
  await adminQuery(`create trigger ${fn} before update on public.session_blocks for each row execute function public.${fn}()`);
  return async () => {
    await adminQuery(`drop trigger if exists ${fn} on public.session_blocks`);
    await adminQuery(`drop function if exists public.${fn}()`);
  };
}
describe("the replacement as the REAL create stored it equals the form's canon, for every variant (and a same-form retry writes nothing)", () => {
  it.each(variants)("%s", async (_name, form) => {
    await signIn();
    const { convertAreaToMultiplexAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
    const oldId = await legacyArea();
    const release = await holdRetire(oldId);
    try {
      const { rows: [{ updated_at }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
      const press = () =>
        convertAreaToMultiplexAction({
          clientId: studio.clientId, sessionId, blockId: oldId, multiplexDeviceId: SENTINEL, expectedUpdatedAt: updated_at as string, legacyPassIds: passIds.get(oldId)!,
          shared: form.shared as never,
          initialSetup: { machineId: SENTINEL, modeKey: "multiplex", idempotencyKey: `canon-${randomUUID()}`.slice(0, 40), groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: form.readings.map((r) => ({ ...r, observationSource: "practitioner-entered" })) }] } as never,
        });
      const first = await press();
      expect(first, "the retire is held, so the first press is a partial that names the replacement").toMatchObject({ ok: false, partial: true });
      expect((first as { replacementToken?: string }).replacementToken, "a version is handed out only for state this press confirmed: the real stored rows equal the form's canon").toMatch(/^v2:/);
      const { rows: claims } = await adminQuery(`select block_id from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
      expect(claims).toHaveLength(1);
      const areaId = claims[0].block_id as string;
      const stored = canonNormalize(await readBack(areaId));
      const formIn: CanonInput = {
        ...(form.shared as Record<string, never>),
        hairsTreated: (form.shared.readings as { hairsTreated: number }).hairsTreated, comments: (form.shared.readings as { comments: string }).comments, observationChips: (form.shared.readings as { observationChips: string[] }).observationChips,
        probeOptionKey: form.shared.probeOptionKey as string, readings: form.readings,
      } as never;
      expect(stored).toEqual(canonNormalize(formIn));
      expect(canonNormalize(canonToInput(stored)), "idempotent on real stored values").toEqual(stored);
      const before = await snapshot(areaId);
      const second = await press();
      expect(second).toMatchObject({ ok: false, partial: true });
      expect(await snapshot(areaId), "a same-form retry writes nothing").toBe(before);
    } finally {
      await release();
    }
  }, 60_000);
});
describe("the closed world of columns, against information_schema", () => {
  it.each(["session_blocks", "session_block_areas", "electrolysis_entries"])("%s: every column is compared or excluded with a reason, and nothing classified is missing", async (table) => {
    const { rows } = await adminQuery(`select column_name from information_schema.columns where table_schema='public' and table_name=$1`, [table]);
    const cols = rows.map((r) => r.column_name as string);
    const compared = Object.keys(CANON_COLUMNS[table] ?? {});
    const excluded = Object.keys(CANON_EXCLUDED[table] ?? {});
    expect(cols.filter((c) => !compared.includes(c) && !excluded.includes(c)), `unclassified ${table} columns`).toEqual([]);
    expect([...compared, ...excluded].filter((c) => !cols.includes(c)), "classified but absent").toEqual([]);
  });
});
describe("a retry's capture is refused when another tab recorded readings after it passed its re-read", () => {
  const latest = async (areaId: string) => {
    const { rows } = await adminQuery(`select field_key, value_numeric::float8 v, revision from public.treatment_setup_readings where session_block_id=$1 and revision=(select max(revision) from public.treatment_setup_readings where session_block_id=$1) order by field_key`, [areaId]);
    return { revision: Number(rows[0].revision), values: Object.fromEntries(rows.map((r) => [r.field_key as string, r.v as number])) };
  };
  const readingsWith = (intensity: number) => [...REQUIRED.filter((r) => r.fieldKey !== "snap_intensity"), num("snap", "snap_intensity", intensity)].map((r) => ({ ...r, observationSource: "practitioner-entered" }));
  it.each([
    ["readings only", {}],
    ["shared fields and readings (the update bumps the version first)", { minutesPerformed: 25 }],
  ])("%s", async (_name, sharedEdit) => {
    await signIn();
    const { convertAreaToMultiplexAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
    const oldId = await legacyArea();
    const release = await holdRetire(oldId);
    try {
      const { rows: [{ updated_at }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
      const press = (form: Form, token?: string) =>
        convertAreaToMultiplexAction({
          clientId: studio.clientId, sessionId, blockId: oldId, multiplexDeviceId: SENTINEL, expectedUpdatedAt: updated_at as string, legacyPassIds: passIds.get(oldId)!, ...(token ? { replacementToken: token } : {}),
          shared: form.shared as never,
          initialSetup: { machineId: SENTINEL, modeKey: "multiplex", idempotencyKey: `canon-${randomUUID()}`.slice(0, 40), groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: form.readings }] } as never,
        });
      const original = { ...base(), readings: readingsWith(60) as never };
      const first = await press(original);
      expect(first).toMatchObject({ ok: false, partial: true });
      const token = (first as { replacementToken?: string }).replacementToken!;
      const { rows: [{ block_id: areaId }] } = await adminQuery(`select block_id from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
      const { rows: [{ group_key: groupKey }] } = await adminQuery(`select group_key from public.treatment_setup_captures where session_block_id=$1 limit 1`, [areaId]);
      const { rows: [{ studio_machine_id: machineId, machine_mode_key: modeKey }] } = await adminQuery(`select studio_machine_id, machine_mode_key from public.session_blocks where id=$1`, [areaId]);
      const before = await latest(areaId as string);
      race.before = async () => {
        const rec = await race.real!({ blockId: areaId, machineId, modeKey, idempotencyKey: `tab2-${randomUUID()}`.slice(0, 40), groups: [{ groupKey, newGroupRef: null, channels: [], readings: readingsWith(70) }], clientId: studio.clientId, sessionId }) as { ok: boolean };
        expect(rec.ok, `the other tab's capture lands: ${JSON.stringify(rec)}`).toBe(true);
      };
      const retry = await press({ shared: { ...base().shared, ...sharedEdit }, readings: readingsWith(55) as never }, token);
      expect(retry, "the stale capture is refused as changed elsewhere").toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
      const after = await latest(areaId as string);
      expect(after.revision, "exactly the other tab's one new revision, nothing from the stale retry").toBe(before.revision + 1);
      expect(after.values.snap_intensity, "the other tab's reading is still the latest stored value").toBe(70);
    } finally {
      await release();
    }
  }, 60_000);
});
describe("a retry's area update never replaces another tab's first-entry edit", () => {
  const tab2Shared = { hairsTreated: 99, comments: "tab2 comment", observationChips: ["Fine hair", "Coarse hair"] };
  it.each([
    ["hairs treated", { hairsTreated: 99, comments: "note", observationChips: ["Fine hair"] }],
    ["comments", { hairsTreated: 12, comments: "tab2 comment", observationChips: ["Fine hair"] }],
    ["chips", { hairsTreated: 12, comments: "note", observationChips: ["Fine hair", "Coarse hair"] }],
    ["all three", tab2Shared],
  ])("%s", async (_name, entryEdit) => {
    await signIn();
    const { convertAreaToMultiplexAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
    const oldId = await legacyArea();
    const release = await holdRetire(oldId);
    try {
      const { rows: [{ updated_at }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
      const press = (form: Form, token?: string) =>
        convertAreaToMultiplexAction({
          clientId: studio.clientId, sessionId, blockId: oldId, multiplexDeviceId: SENTINEL, expectedUpdatedAt: updated_at as string, legacyPassIds: passIds.get(oldId)!, ...(token ? { replacementToken: token } : {}),
          shared: form.shared as never,
          initialSetup: { machineId: SENTINEL, modeKey: "multiplex", idempotencyKey: `canon-${randomUUID()}`.slice(0, 40), groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: form.readings.map((r) => ({ ...r, observationSource: "practitioner-entered" })) }] } as never,
        });
      const first = await press(base());
      const token = (first as { replacementToken?: string }).replacementToken!;
      expect(token).toMatch(/^v2:/);
      const { rows: [{ block_id: areaId }] } = await adminQuery(`select block_id from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
      const entryOf = async () => (await adminQuery(`select id, hairs_treated, comments, observation_chips from public.electrolysis_entries where block_id=$1 and deleted_at is null order by created_at limit 1`, [areaId])).rows[0];
      const entry = await entryOf();
      upd.before = async () => {
        const { rows: [b] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [areaId]);
        const res = await upd.real!({
          clientId: studio.clientId, sessionId, blockId: areaId, firstEntryId: entry.id, expectedUpdatedAt: b.updated_at, mode: null, apilusModality: null, energyLevel: null, machineFrequency: null,
          minutesPerformed: 20, probeOptionKey: PROBE, probeLotNumber: "LOT-CANON-1", probeLotConfirmed: true, probeInventoryItemId: null, areas: [{ area: "Chin", laterality: "left" }],
          readings: entryEdit, toleranceRating: 3, reactionType: null, reactionNotes: null, cautionForNextSession: false, cautionNote: null, numbingStatus: null, numbingNotes: null,
        }) as { ok: boolean; error?: string };
        expect(res.ok, `the other tab's entry edit lands: ${JSON.stringify(res)}`).toBe(true);
      };
      const retry = await press({ ...base(), shared: { ...base().shared, minutesPerformed: 25 } }, token);
      expect(retry, "the stale update is refused as changed elsewhere").toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
      const after = await entryOf();
      expect({ hairs: after.hairs_treated, comments: after.comments, chips: after.observation_chips }, "the other tab's entry edit is still what is stored").toEqual({ hairs: (entryEdit as typeof tab2Shared).hairsTreated, comments: (entryEdit as typeof tab2Shared).comments, chips: (entryEdit as typeof tab2Shared).observationChips });
    } finally {
      await release();
    }
  }, 60_000);
});
describe("the retire never voids a legacy-area edit made in another tab", () => {
  const editLegacy = async (oldId: string) => {
    const { rows: [b] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
    const { rows: [e] } = await adminQuery(`select id from public.electrolysis_entries where block_id=$1 and deleted_at is null order by created_at limit 1`, [oldId]);
    const res = await upd.real!({
      clientId: studio.clientId, sessionId, blockId: oldId, firstEntryId: e?.id ?? null, expectedUpdatedAt: b.updated_at, mode: "thermo", apilusModality: "Picoflash", energyLevel: 10, machineFrequency: "13.56 MHz",
      minutesPerformed: 33, probeOptionKey: PROBE, areas: [{ area: "Chin", laterality: "left" }], readings: { hairsTreated: 77, comments: "legacy edit in tab 2", observationChips: [] },
    }) as { ok: boolean; error?: string };
    expect(res.ok, `the other tab's legacy edit lands: ${JSON.stringify(res)}`).toBe(true);
  };
  const legacyState = async (oldId: string) => {
    const { rows: [b] } = await adminQuery(`select deleted_at, minutes_performed from public.session_blocks where id=$1`, [oldId]);
    const { rows: en } = await adminQuery(`select deleted_at, hairs_treated, comments from public.electrolysis_entries where block_id=$1`, [oldId]);
    return { blockDeleted: b.deleted_at !== null, minutes: b.minutes_performed, entries: en.map((r) => ({ deleted: r.deleted_at !== null, hairs: r.hairs_treated, comments: r.comments })).sort((a, b2) => JSON.stringify(a).localeCompare(JSON.stringify(b2))) };
  };
  const setup = async () => {
    await signIn();
    const m = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
    const oldId = await legacyArea();
    const release = await holdRetire(oldId);
    const { rows: [{ updated_at }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
    const press = (form: Form, token?: string) =>
      m.convertAreaToMultiplexAction({
        clientId: studio.clientId, sessionId, blockId: oldId, multiplexDeviceId: SENTINEL, expectedUpdatedAt: updated_at as string, legacyPassIds: passIds.get(oldId)!, ...(token ? { replacementToken: token } : {}),
        shared: form.shared as never,
        initialSetup: { machineId: SENTINEL, modeKey: "multiplex", idempotencyKey: `canon-${randomUUID()}`.slice(0, 40), groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: form.readings.map((r) => ({ ...r, observationSource: "practitioner-entered" })) }] } as never,
      });
    return { m, oldId, release, press, formVersion: updated_at as string };
  };
  it("Finish (the pending banner) after a legacy edit: refused, the edit stays live", async () => {
    const { m, oldId, release, press, formVersion } = await setup();
    try {
      await press(base());
      const { rows: [{ block_id: twinId }] } = await adminQuery(`select block_id from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
      await editLegacy(oldId);
      const edited = await legacyState(oldId);
      expect(edited.blockDeleted).toBe(false);
      expect(edited.minutes).toBe(33);
      await release();
      const res = await m.finishMultiplexSwitchAction({ clientId: studio.clientId, sessionId, legacyBlockId: oldId, twinBlockId: twinId, legacyUpdatedAt: formVersion, legacyPassIds: passIds.get(oldId) } as never);
      expect(res, "refused as changed elsewhere").toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
      expect(await legacyState(oldId), "the legacy edit is live and nothing was voided").toEqual(edited);
    } finally {
      await release().catch(() => undefined);
    }
  }, 60_000);
  it("a retry after a legacy edit: refused, the edit stays live", async () => {
    const { oldId, release, press } = await setup();
    try {
      const first = await press(base());
      const token = (first as { replacementToken?: string }).replacementToken;
      await editLegacy(oldId);
      const edited = await legacyState(oldId);
      expect(edited.blockDeleted).toBe(false);
      await release();
      const retry = await press(base(), token);
      expect(retry, "refused (stale form version or changed elsewhere)").toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
      expect(await legacyState(oldId)).toEqual(edited);
    } finally {
      await release().catch(() => undefined);
    }
  }, 60_000);
  it("a legacy edit landing inside the retry press (after its version check, before the retire): refused, the edit stays live", async () => {
    const { oldId, release, press } = await setup();
    try {
      const first = await press(base());
      const token = (first as { replacementToken?: string }).replacementToken;
      await release();
      let edited: Awaited<ReturnType<typeof legacyState>> | null = null;
      race.before = async () => { await editLegacy(oldId); edited = await legacyState(oldId); };
      const retry = await press({ ...base(), readings: [...REQUIRED.filter((r) => r.fieldKey !== "snap_intensity"), num("snap", "snap_intensity", 58)].map((r) => ({ ...r, observationSource: "practitioner-entered" })) as never }, token);
      expect(retry, "refused as changed elsewhere").toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
      expect(edited, "the other tab's edit landed inside the press").not.toBeNull();
      expect(await legacyState(oldId)).toEqual(edited);
    } finally {
      await release().catch(() => undefined);
    }
  }, 60_000);
});
describe("the retire never voids a pass another tab ADDED to the earlier area (real add-pass path)", () => {
  const addPass = async (oldId: string) => {
    const form = new FormData();
    form.set("session_id", sessionId);
    form.set("client_id", studio.clientId);
    form.set("block_id", oldId);
    form.set("areas", JSON.stringify(["Chin"]));
    form.set("mode", "thermo");
    form.set("apilus_modality", "Picoflash");
    form.set("energy_level", "10");
    form.set("machine_frequency", "13.56 MHz");
    form.set("minutes_performed", "15");
    form.set("hairs_treated", "55");
    form.set("thermolysis_intensity_percent", "40");
    form.set("thermolysis_duration_seconds", "3");
    const { addElectrolysisEntryAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/actions");
    form.set("submission_id", randomUUID());
    await addElectrolysisEntryAction(form);
    const { rows } = await adminQuery(`select id from public.electrolysis_entries where block_id=$1 and hairs_treated=55`, [oldId]);
    expect(rows, "the other tab's pass was added").toHaveLength(1);
    return rows[0].id as string;
  };
  const stateOf = async (oldId: string, passId: string) => {
    const { rows: [b] } = await adminQuery(`select deleted_at from public.session_blocks where id=$1`, [oldId]);
    const { rows: [e] } = await adminQuery(`select deleted_at from public.electrolysis_entries where id=$1`, [passId]);
    return { blockLive: b.deleted_at === null, passLive: e.deleted_at === null };
  };
  const setup = async () => {
    await signIn();
    const m = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
    const oldId = await legacyArea();
    const { rows: [{ updated_at }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
    const press = (token?: string, form: Form = base()) =>
      m.convertAreaToMultiplexAction({
        clientId: studio.clientId, sessionId, blockId: oldId, multiplexDeviceId: SENTINEL, expectedUpdatedAt: updated_at as string, legacyPassIds: passIds.get(oldId)!, ...(token ? { replacementToken: token } : {}),
        shared: form.shared as never,
        initialSetup: { machineId: SENTINEL, modeKey: "multiplex", idempotencyKey: `canon-${randomUUID()}`.slice(0, 40), groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: form.readings.map((r) => ({ ...r, observationSource: "practitioner-entered" })) }] } as never,
      });
    return { m, oldId, press, formVersion: updated_at as string };
  };
  it("first press: a pass added after the replacement was made and before the retire is refused and stays live", async () => {
    const { m, oldId, press } = await setup();
    let added = "";
    upd.afterCreate = async () => { added = await addPass(oldId); };
    const res = await press();
    expect(added).not.toBe("");
    expect(res, "refused as changed elsewhere").toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
    expect(await stateOf(oldId, added)).toEqual({ blockLive: true, passLive: true });
    const { rows: [{ block_id: twinId }] } = await adminQuery(`select block_id from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
    const { rows: [twin] } = await adminQuery(`select deleted_at from public.session_blocks where id=$1`, [twinId]);
    expect(twin.deleted_at, "the replacement is live").toBeNull();
    const { rows: [{ updated_at: nowVersion }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
    const { rows: seenNow } = await adminQuery(`select id from public.electrolysis_entries where block_id=$1 and deleted_at is null`, [oldId]);
    const done = await m.finishMultiplexSwitchAction({ clientId: studio.clientId, sessionId, legacyBlockId: oldId, twinBlockId: twinId, legacyUpdatedAt: nowVersion, legacyPassIds: seenNow.map((r) => r.id as string) } as never);
    expect(done, "Finish completes it").toMatchObject({ ok: true });
    const { rows: [fin] } = await adminQuery(`select deleted_at from public.session_blocks where id=$1`, [oldId]);
    expect(fin.deleted_at, "the earlier area is retired by Finish").not.toBeNull();
  }, 60_000);
  it("retry: a pass added inside the retry press (before its retire) is refused and stays live", async () => {
    const { oldId, press } = await setup();
    const release = await holdRetire(oldId);
    try {
      const first = await press();
      const token = (first as { replacementToken?: string }).replacementToken;
      await release();
      let added = "";
      race.before = async () => { added = await addPass(oldId); };
      const retry = await press(token, { ...base(), readings: [...REQUIRED.filter((r) => r.fieldKey !== "snap_intensity"), num("snap", "snap_intensity", 58)] as never });
      expect(added).not.toBe("");
      expect(retry, "refused as changed elsewhere").toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
      expect(await stateOf(oldId, added)).toEqual({ blockLive: true, passLive: true });
    } finally {
      await release().catch(() => undefined);
    }
  }, 60_000);
  it("Finish: a pass added after the banner rendered is refused and stays live", async () => {
    const { m, oldId, press, formVersion } = await setup();
    const release = await holdRetire(oldId);
    try {
      await press();
      const { rows: [{ block_id: twinId }] } = await adminQuery(`select block_id from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
      const added = await addPass(oldId);
      await release();
      const res = await m.finishMultiplexSwitchAction({ clientId: studio.clientId, sessionId, legacyBlockId: oldId, twinBlockId: twinId, legacyUpdatedAt: formVersion, legacyPassIds: passIds.get(oldId)! } as never);
      expect(res, "refused as changed elsewhere").toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
      expect(await stateOf(oldId, added)).toEqual({ blockLive: true, passLive: true });
    } finally {
      await release().catch(() => undefined);
    }
  }, 60_000);
});
describe("the retirement race: a write landing after the press's last read stays visible and the switch asks for a reload", () => {
  const RELOAD = "This area changed elsewhere. Reload, then make changes in the new MultiPlex area.";
  const addPass = async (oldId: string) => {
    const form = new FormData();
    for (const [k, v] of Object.entries({ session_id: sessionId, client_id: studio.clientId, block_id: oldId, areas: JSON.stringify(["Chin"]), mode: "thermo", apilus_modality: "Picoflash", energy_level: "10", machine_frequency: "13.56 MHz", minutes_performed: "15", hairs_treated: "66", thermolysis_intensity_percent: "40", thermolysis_duration_seconds: "3" })) form.set(k, v);
    const { addElectrolysisEntryAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/actions");
    form.set("submission_id", randomUUID());
    await addElectrolysisEntryAction(form);
    const { rows } = await adminQuery(`select id from public.electrolysis_entries where block_id=$1 and hairs_treated=66 and deleted_at is null`, [oldId]);
    expect(rows, "the other tab's pass was added").toHaveLength(1);
    return rows[0].id as string;
  };
  const editLegacy = async (oldId: string) => {
    const { rows: [b] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
    const { rows: [e] } = await adminQuery(`select id from public.electrolysis_entries where block_id=$1 and deleted_at is null order by created_at limit 1`, [oldId]);
    const res = await upd.real!({
      clientId: studio.clientId, sessionId, blockId: oldId, firstEntryId: e?.id ?? null, expectedUpdatedAt: b.updated_at, mode: "thermo", apilusModality: "Picoflash", energyLevel: 10, machineFrequency: "13.56 MHz",
      minutesPerformed: 44, probeOptionKey: PROBE, areas: [{ area: "Chin", laterality: "left" }], readings: { hairsTreated: 88, comments: "race edit in tab 2", observationChips: [] },
    }) as { ok: boolean; error?: string };
    expect(res.ok, `the other tab's edit lands: ${JSON.stringify(res)}`).toBe(true);
  };
  const state = async (oldId: string) => {
    const { rows: [b] } = await adminQuery(`select deleted_at, minutes_performed from public.session_blocks where id=$1`, [oldId]);
    const { rows: en } = await adminQuery(`select id, deleted_at, hairs_treated from public.electrolysis_entries where block_id=$1 order by id`, [oldId]);
    return { blockLive: b.deleted_at === null, minutes: b.minutes_performed, passes: en.map((r) => ({ id: r.id as string, live: r.deleted_at === null, hairs: r.hairs_treated })) };
  };
  const setup = async () => {
    await signIn();
    const m = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
    const oldId = await legacyArea();
    const { rows: [{ updated_at }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
    const press = () =>
      m.convertAreaToMultiplexAction({
        clientId: studio.clientId, sessionId, blockId: oldId, multiplexDeviceId: SENTINEL, expectedUpdatedAt: updated_at as string, legacyPassIds: passIds.get(oldId)!,
        shared: base().shared as never,
        initialSetup: { machineId: SENTINEL, modeKey: "multiplex", idempotencyKey: `canon-${randomUUID()}`.slice(0, 40), groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: base().readings.map((r) => ({ ...r, observationSource: "practitioner-entered" })) }] } as never,
      });
    return { m, oldId, press, formVersion: updated_at as string };
  };
  it("first press: another tab ADDS A PASS after the press's last read: refused (reload), the pass, the seen pass and the area stay live", async () => {
    const { oldId, press } = await setup();
    let added = "";
    wire.beforeRetire = async () => { added = await addPass(oldId); };
    const res = await press();
    expect(added, "the other tab's pass landed inside the press, after its last read").not.toBe("");
    expect(res).toEqual({ ok: false, error: RELOAD });
    const after = await state(oldId);
    expect(after.blockLive, "the earlier area is not hidden").toBe(true);
    expect(after.passes.find((p) => p.id === added), "the other tab's pass is visible").toMatchObject({ live: true, hairs: 66 });
    expect(after.passes.filter((p) => !p.live), "nothing was voided, not even the passes the press saw").toEqual([]);
  }, 60_000);
  it("first press: another tab EDITS the earlier area after the press's last read: refused (reload), the edit and every pass stay live", async () => {
    const { oldId, press } = await setup();
    let landed = false;
    wire.beforeRetire = async () => { await editLegacy(oldId); landed = true; };
    const res = await press();
    expect(landed, "the other tab's edit landed inside the press, after its last read").toBe(true);
    expect(res).toEqual({ ok: false, error: RELOAD });
    const after = await state(oldId);
    expect(after.blockLive, "the edited area is not hidden").toBe(true);
    expect(after.minutes, "the other tab's edit is what is stored").toBe(44);
    expect(after.passes.filter((p) => !p.live), "nothing was voided").toEqual([]);
    expect(after.passes.some((p) => p.hairs === 88), "the edited reading is visible").toBe(true);
  }, 60_000);
  it("Finish (the pending banner): another tab ADDS A PASS after Finish's last read: refused (reload), everything stays live", async () => {
    const { m, oldId, press, formVersion } = await setup();
    const release = await holdRetire(oldId);
    try {
      await press();
    } finally {
      await release();
    }
    const { rows: [{ block_id: twinId }] } = await adminQuery(`select block_id from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
    const { rows: [{ updated_at: bannerVersion }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
    const { rows: seen } = await adminQuery(`select id from public.electrolysis_entries where block_id=$1 and deleted_at is null`, [oldId]);
    const before = await state(oldId);
    expect(before.blockLive).toBe(true);
    expect(bannerVersion).toBe(formVersion);
    let added = "";
    wire.beforeRetire = async () => { added = await addPass(oldId); };
    const res = await m.finishMultiplexSwitchAction({ clientId: studio.clientId, sessionId, legacyBlockId: oldId, twinBlockId: twinId, legacyUpdatedAt: bannerVersion, legacyPassIds: seen.map((r) => r.id as string) } as never);
    expect(added, "the other tab's pass landed inside Finish, after its last read").not.toBe("");
    expect(res).toEqual({ ok: false, error: RELOAD });
    const after = await state(oldId);
    expect(after.blockLive).toBe(true);
    expect(after.passes.find((p) => p.id === added)).toMatchObject({ live: true, hairs: 66 });
    expect(after.passes.filter((p) => p.live).length, "every pass the banner saw is still live too").toBe(seen.length + 1);
  }, 60_000);
  const HAS_CAPTURES_UNCHANGED = "This area has recorded machine settings, so it can't be switched to MultiPlex. It stays as it is. Nothing was changed.";
  const HAS_CAPTURES_KEPT = "This area has recorded machine settings, so it can't be switched to MultiPlex. It stays as it is, and the new MultiPlex area is kept.";
  let machineId = "";
  const recordCapture = async (oldId: string): Promise<string> => {
    const c = purContract!;
    if (!machineId) {
      const opts = c.p_requires_installed_option ? [c.p_requires_installed_option] : [];
      const { rows: [{ id }] } = await userQuery(ownerUserId, `select public.register_studio_machine($1, $2, $3, $4, $5) as id`, [studio.studioId, PUR, c.p_machine_profile_version, `Room race ${randomUUID().slice(0, 6)}`, opts]);
      machineId = id as string;
    }
    const fields = c.p_fields as Array<{ stage_key: string; field_key: string; native_unit: string; decimals: number }>;
    const readings = REQUIRED.map((r) => {
      const f = fields.find((x) => x.field_key === r.fieldKey && (x.stage_key || null) === r.stageKey)!;
      return { ...(r.stageKey ? { stage_key: r.stageKey } : {}), field_key: r.fieldKey, value: String((r.value as { value: number }).value), native_unit: f.native_unit, decimals: f.decimals, observation_source: "practitioner-entered" };
    });
    await userQuery(ownerUserId, `select public.record_treatment_setup_group($1::uuid, $2::uuid, 'multiplex', null, '{}'::smallint[], $3::jsonb, $4::uuid, $5::uuid, 'g') as n`, [oldId, machineId, JSON.stringify(readings), sessionId, studio.clientId]);
    const { rows } = await adminQuery(`select id from public.treatment_setup_captures where session_block_id=$1`, [oldId]);
    expect(rows, "the other tab's capture landed on the earlier area").toHaveLength(1);
    return rows[0].id as string;
  };
  const captureState = async (oldId: string) => {
    const { rows: [b] } = await adminQuery(`select deleted_at from public.session_blocks where id=$1`, [oldId]);
    const { rows: cs } = await adminQuery(`select id from public.treatment_setup_captures where session_block_id=$1`, [oldId]);
    const { rows: en } = await adminQuery(`select count(*)::int n from public.electrolysis_entries where block_id=$1 and deleted_at is not null`, [oldId]);
    return { blockLive: b.deleted_at === null, captureIds: cs.map((r) => r.id as string), voidedPasses: en[0].n as number };
  };
  it("first press on an area that ALREADY holds machine settings (recorded before the page loaded): refused before anything is made; the area, its passes and the capture are unchanged", async () => {
    const { oldId, press } = await setup();
    const captured = await recordCapture(oldId);
    const before = await captureState(oldId);
    const res = await press();
    expect(res).toEqual({ ok: false, error: HAS_CAPTURES_UNCHANGED });
    expect(await captureState(oldId)).toEqual(before);
    expect(before).toEqual({ blockLive: true, captureIds: [captured], voidedPasses: 0 });
    const { rows: claims } = await adminQuery(`select 1 from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
    expect(claims, "no MultiPlex area was made").toHaveLength(0);
  }, 60_000);
  it("first press: another tab RECORDS MACHINE SETTINGS on the earlier area after the press's last read: refused (not reload), the capture and the area stay visible", async () => {
    const { oldId, press } = await setup();
    let captured = "";
    wire.beforeRetire = async () => { captured = await recordCapture(oldId); };
    const res = await press();
    expect(captured, "the other tab's capture landed inside the press, after its last read").not.toBe("");
    expect(res).toEqual({ ok: false, error: HAS_CAPTURES_KEPT });
    const after = await captureState(oldId);
    expect(after.blockLive, "the earlier area (and the capture on it) is not hidden").toBe(true);
    expect(after.captureIds).toEqual([captured]);
    expect(after.voidedPasses, "nothing was voided").toBe(0);
  }, 60_000);
  it("Finish (the pending banner): another tab RECORDS MACHINE SETTINGS after Finish's last read: refused (not reload), the capture and the area stay visible", async () => {
    const { m, oldId, press } = await setup();
    const release = await holdRetire(oldId);
    try {
      await press();
    } finally {
      await release();
    }
    const { rows: [{ block_id: twinId }] } = await adminQuery(`select block_id from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
    const { rows: [{ updated_at: bannerVersion }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
    const { rows: seen } = await adminQuery(`select id from public.electrolysis_entries where block_id=$1 and deleted_at is null`, [oldId]);
    expect((await captureState(oldId)).captureIds, "the banner rendered with no capture on the earlier area").toEqual([]);
    let captured = "";
    wire.beforeRetire = async () => { captured = await recordCapture(oldId); };
    const res = await m.finishMultiplexSwitchAction({ clientId: studio.clientId, sessionId, legacyBlockId: oldId, twinBlockId: twinId, legacyUpdatedAt: bannerVersion, legacyPassIds: seen.map((r) => r.id as string) } as never);
    expect(captured, "the other tab's capture landed inside Finish, after its last read").not.toBe("");
    expect(res).toEqual({ ok: false, error: HAS_CAPTURES_KEPT });
    const after = await captureState(oldId);
    expect(after.blockLive).toBe(true);
    expect(after.captureIds).toEqual([captured]);
    expect(after.voidedPasses).toBe(0);
  }, 60_000);
});
describe("a pass another tab REMOVED after this editor opened is never carried into the replacement (real remove-pass path)", () => {
  const STALE = "This settings block was changed elsewhere. Reload the session and re-apply your edit.";
  const RELOAD = "This area changed elsewhere. Reload, then make changes in the new MultiPlex area.";
  const GONE = { hairs: 71, comments: "removed-pass marker 0411", chips: ["Fine hair"] };
  const open = async () => {
    await signIn();
    const m = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
    const oldId = await legacyArea();
    const [firstId] = passIds.get(oldId)!;
    await adminTx(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(`update public.electrolysis_entries set hairs_treated=$2, comments=$3, observation_chips=$4::jsonb, created_at=now() - interval '1 minute' where id=$1`, [firstId, GONE.hairs, GONE.comments, JSON.stringify(GONE.chips)]);
    });
    const secondId = randomUUID();
    await adminQuery(`insert into public.electrolysis_entries (id, session_id, block_id, area, areas, mode, thermolysis_intensity_percent, thermolysis_duration_seconds, hairs_treated) values ($1,$2,$3,'Chin',array['Chin']::text[],'thermo',40,3,9)`, [secondId, sessionId, oldId]);
    const { rows: [{ updated_at }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') as updated_at from public.session_blocks where id=$1`, [oldId]);
    const seen = [firstId!, secondId];
    const shared = { ...base().shared, readings: { hairsTreated: GONE.hairs, comments: GONE.comments, observationChips: GONE.chips } };
    const press = () =>
      m.convertAreaToMultiplexAction({
        clientId: studio.clientId, sessionId, blockId: oldId, multiplexDeviceId: SENTINEL, expectedUpdatedAt: updated_at as string, legacyPassIds: seen,
        shared: shared as never,
        initialSetup: { machineId: SENTINEL, modeKey: "multiplex", idempotencyKey: `canon-${randomUUID()}`.slice(0, 40), groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: base().readings.map((r) => ({ ...r, observationSource: "practitioner-entered" })) }] } as never,
      });
    const removeFirst = async () => {
      const form = new FormData();
      form.set("id", firstId!); form.set("session_id", sessionId); form.set("client_id", studio.clientId); form.set("reason", "removed in another tab");
      const { deleteElectrolysisEntryAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/actions");
      await deleteElectrolysisEntryAction(form);
    };
    const blocksInSession = async () => (await adminQuery(`select id from public.session_blocks where session_id=$1 order by id`, [sessionId])).rows.map((r) => r.id as string);
    return { oldId, firstId: firstId!, secondId, version: updated_at as string, press, removeFirst, blocksInSession };
  };
  const state = async (oldId: string, firstId: string, secondId: string) => {
    const { rows: [b] } = await adminQuery(`select deleted_at, (to_json(updated_at)#>>'{}') v from public.session_blocks where id=$1`, [oldId]);
    const { rows: en } = await adminQuery(`select id, deleted_at, delete_reason from public.electrolysis_entries where id = any($1::uuid[])`, [[firstId, secondId]]);
    const of = (id: string) => en.find((r) => r.id === id)!;
    return { blockLive: b.deleted_at === null, version: b.v as string, first: { live: of(firstId).deleted_at === null, reason: of(firstId).delete_reason }, secondLive: of(secondId).deleted_at === null };
  };
  const carriedAnywhere = async () =>
    (await adminQuery(`select e.id from public.electrolysis_entries e where e.session_id=$1 and e.deleted_at is null and (e.hairs_treated=$2 or e.comments=$3)`, [sessionId, GONE.hairs, GONE.comments])).rows;
  it("first press after another tab removed the first pass: refused before anything is made; no replacement, the removed pass's data appears nowhere live, the earlier area and its other pass stay live", async () => {
    const { oldId, firstId, secondId, version, press, removeFirst, blocksInSession } = await open();
    await removeFirst();
    const removed = await state(oldId, firstId, secondId);
    expect(removed, "the other tab's remove landed and did NOT move the area's version").toEqual({ blockLive: true, version, first: { live: false, reason: "removed in another tab" }, secondLive: true });
    const blocksBefore = await blocksInSession();
    const res = await press();
    expect(res).toEqual({ ok: false, error: STALE });
    const { rows: claims } = await adminQuery(`select 1 from public.treatment_area_create_claims where session_id=$1 and idempotency_key like $2`, [sessionId, `mpx-convert-${oldId}%`]);
    expect(claims, "no MultiPlex area was claimed").toHaveLength(0);
    expect(await blocksInSession(), "no area was made in the session").toEqual(blocksBefore);
    expect(await carriedAnywhere(), "the removed pass's hairs and notes are live nowhere").toEqual([]);
    expect(await state(oldId, firstId, secondId), "the earlier area is untouched: still live, the removed pass still removed by the other tab, the other pass live").toEqual(removed);
  }, 60_000);
  it("a remove landing inside the press (after its last read, before the retire): the retire refuses (reload); the earlier area and its other pass stay live and nothing is re-voided", async () => {
    const { oldId, firstId, secondId, press, removeFirst } = await open();
    let landed = false;
    wire.beforeRetire = async () => { await removeFirst(); landed = true; };
    const res = await press();
    expect(landed, "the other tab's remove landed inside the press, after its last read").toBe(true);
    expect(res).toEqual({ ok: false, error: RELOAD });
    const after = await state(oldId, firstId, secondId);
    expect(after.blockLive, "the earlier area is not hidden").toBe(true);
    expect(after.first, "the removed pass keeps the other tab's removal, not the switch's").toEqual({ live: false, reason: "removed in another tab" });
    expect(after.secondLive, "the pass the press saw that is still live was not voided").toBe(true);
  }, 60_000);
});
