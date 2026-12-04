import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eMember, sql } from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { planContractPublication } from "../lib/machines/contract-publication";

// HON-8 (Sam, hone.care): "Start from last session" / copy writes a LEGACY area (no machine identity). Choosing Thermolysis -> Modality -> MultiPlex in that
// copied area switches the form to the MultiPlex fields IN PLACE: no confirmation panel, NOTHING written on selection. The normal Save performs the switch.
//   * the EL, slow, flash and pulse count fields appear at once; switching back restores the original fields and what was typed (notes kept);
//   * Save creates the native MultiPlex area (same body areas, side, probe, lot, notes, chips, and the MultiPlex readings typed here) and retires the copied
//     legacy one, this visit only; the source session is byte-unchanged (a database digest before and after);
//   * a failed create leaves the copied area exactly as it was; a failed retire followed by Save again leaves exactly ONE area;
//   * an area that is already structured MultiPlex still reopens and edits;
//   * an area WITH photos switches too: the photo is never moved or voided (see the photo block below).
// iPad WebKit emulation (the engine behind iPad Safari; NOT real Safari, NOT a real device). Runs only in the non-required `webkit-ipad-multiplex`
// project (HONE_E2E_WEBKIT=1) and skips everywhere else. Synthetic data only; the studio has no registered xCell unit.
const T = 30_000;
test.beforeEach(({}, info: TestInfo) => { test.skip(info.project.name !== "webkit-ipad-multiplex", "runs in the webkit-ipad-multiplex project"); });

const XCELL = "dectro-apilus:xcell-pur";
const modality = (page: Page) => page.getByTestId("modality-select");
const inputs = (page: Page) => page.getByTestId("machine-setting-draft").locator("input");

// The MultiPlex fields the form shows in place (the same draft a brand-new MultiPlex area uses): EL, UL is never shown, slow duration and intensity, flash
// duration and intensity, pulse count and the optional interval.
async function expectInPlaceFields(page: Page) {
  await expect(inputs(page), "the MultiPlex fields appear at once, in place").toHaveCount(7, { timeout: T });
  await expect(page.getByTestId("multiplex-convert-panel"), "there is no confirmation panel").toHaveCount(0);
  await expect(page.getByTestId("multiplex-inplace-summary"), "a quiet line, not a gate").toBeVisible();
  await expect(page.getByTestId("reading-displayed_ul"), "no UL under MultiPlex").toHaveCount(0);
  await expect(page.locator("label", { hasText: "Thermolysis intensity" }), "no legacy thermolysis box under MultiPlex").toHaveCount(0);
}
async function fillMultiplex(page: Page) {
  await inputs(page).nth(0).fill("12"); // EL, exactly as displayed
  await inputs(page).nth(1).fill("1.85");
  await inputs(page).nth(2).fill("30");
  await inputs(page).nth(3).fill("0.033");
  await inputs(page).nth(4).fill("60");
  await inputs(page).nth(5).fill("3");
}
const SAVE = "save-treatment-area";
/** Evidence screenshots, written only when HON8_SHOT_DIR is set (never in CI). Names carry no ids. */
async function shot(page: Page, name: string) {
  const dir = process.env.HON8_SHOT_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
}
const readingsOf = async (blockId: string) =>
  Object.fromEntries(
    (await sql<{ k: string; v: string | null; t: string | null }>(
      `select coalesce(stage_key || '.', '') || field_key as k, value_numeric::text as v, value_text as t from public.treatment_setup_readings where session_block_id=$1`,
      [blockId],
    )).map((r) => [r.k, r.v ?? r.t]),
  );
async function expectReadingsOnCard(page: Page, areaId: string) {
  // The values typed in place were stored on the NEW area, EL included (as displayed, never calculated or defaulted).
  await expect.poll(async () => Object.keys(await readingsOf(areaId)).length, { timeout: T }).toBeGreaterThan(0);
  const r = await readingsOf(areaId);
  expect(r["displayed_el"], "EL as typed").toBe("12");
  expect(r["slow_thermolysis.slow_thermolysis_duration"]).toBe("1.85");
  expect(r["snap.snap_duration"]).toBe("0.033");
  expect(r["snap.snap_count"], "the pulse count actually entered").toBe("3");
  expect("displayed_ul" in r, "blank UL stays blank").toBe(false);
  await page.reload();
  const card = page.getByTestId(`area-section-${areaId}`);
  await expect(card.getByTestId("machine-recorded-setups")).toBeVisible({ timeout: T });
  await expect(card).toContainText("1.85");
  await expect(card).toContainText("0.033");
  await expect(card).toContainText(/Pulse count\s*3/);
  await expect(card, "EL as typed").toContainText("12");
}

async function seedCopy() {
  const s = await seedE2eStudio();
  const member = await seedE2eMember(s);
  for (const c of planContractPublication().publish.filter((p) => p.p_machine_profile_id === XCELL)) {
    await sql("select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)", [c.p_machine_profile_id, c.p_machine_profile_version, c.p_mode_key, c.p_channels_max, c.p_requires_installed_option, JSON.stringify(c.p_fields)]);
  }
  const clientId = randomUUID(), previousSessionId = randomUUID(), todaySessionId = randomUUID(), blockId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`, [clientId, s.studioId, `Synthetic Client ${s.studioId.slice(0, 4)}`, `c-${s.studioId.slice(0, 8)}@example.test`]);
  const [{ id: pracId, user_id: actor }] = await sql<{ id: string; user_id: string }>(`select id, user_id from public.practitioners where studio_id=$1 and user_id is not null order by created_at limit 1`, [s.studioId]);
  await sql(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at) values ($1,$2,$3,$4,'electrolysis','2026-01-01T10:00:00Z')`, [previousSessionId, s.studioId, clientId, pracId]);
  await sql(
    `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, mode, apilus_modality, energy_level, machine_frequency, probe_key, probe_brand, probe_material, probe_piece_type, probe_shank, probe_size_value, probe_length, probe_label)
     values ($1,$2,$3,1,'Chin','left','thermo','Picoflash',10,'13.56 MHz','sterex-gold-two-piece-f3-short','Sterex','Gold','Two-piece','F','3','Short','Sterex · Gold · Two-piece · F3 Short')`,
    [blockId, s.studioId, previousSessionId],
  );
  await sql(`insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order) values ($1,$2,$3,'Chin','left',0)`, [randomUUID(), s.studioId, blockId]);
  await sql(`insert into public.electrolysis_entries (id, session_id, block_id, area, areas, mode, apilus_modality, energy_level, machine_frequency, thermolysis_intensity_percent, thermolysis_duration_seconds, pulse_count) values ($1,$2,$3,'Chin',array['Chin']::text[],'thermo','Picoflash',10,'13.56 MHz',40,3,2)`, [randomUUID(), previousSessionId, blockId]);
  await sql(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at) values ($1,$2,$3,$4,'electrolysis','2026-06-01T10:00:00Z')`, [todaySessionId, s.studioId, clientId, pracId]);
  return { s, member, clientId, previousSessionId, todaySessionId, actor };
}

/** Everything the source session holds, hashed: blocks, areas, entries and recorded setup readings. */
async function sourceDigest(sessionId: string): Promise<string> {
  const [{ d }] = await sql<{ d: string }>(
    `select md5(coalesce((
       select string_agg(x, '|' order by x) from (
         select 'b:' || to_jsonb(b)::text as x from public.session_blocks b where b.session_id = $1
         union all select 'a:' || to_jsonb(a)::text from public.session_block_areas a join public.session_blocks b on b.id = a.session_block_id where b.session_id = $1
         union all select 'e:' || to_jsonb(e)::text from public.electrolysis_entries e where e.session_id = $1
         union all select 's:' || to_jsonb(r)::text from public.treatment_setup_readings r join public.session_blocks b on b.id = r.session_block_id where b.session_id = $1
       ) t), '')) as d`,
    [sessionId],
  );
  return d;
}
type Row = { id: string; deleted_at: string | null; mode: string | null; apilus_modality: string | null; machine_profile_id: string | null; machine_mode_key: string | null; primary_area: string | null; side: string | null; probe_key: string | null; probe_lot_number: string | null; probe_lot_confirmed: boolean | null; sort_order: number };
const blocksOf = (sessionId: string) => sql<Row>(`select id, deleted_at::text, mode, apilus_modality, machine_profile_id, machine_mode_key, primary_area, side, probe_key, probe_lot_number, probe_lot_confirmed, sort_order from public.session_blocks where session_id=$1 order by sort_order, created_at`, [sessionId]);

/** The copy, exactly as Sam did it: the empty chart's "Start from last session", landing in the copied area's editor. Then what the practitioner typed and saved there. */
async function copyIntoToday(page: Page, f: Awaited<ReturnType<typeof seedCopy>>, opts: { legacyShapes?: boolean } = {}) {
  await page.setViewportSize({ width: 810, height: 1080 });
  await loginByMagicLink(page, f.member.email);
  await page.goto(`/clients/${f.clientId}/sessions/${f.todaySessionId}`);
  await page.getByTestId("copy-previous-fast-start").click({ timeout: T });
  await expect(modality(page)).toBeVisible({ timeout: T });
  const live = (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at);
  expect(live, "the copy wrote ONE legacy area with no machine identity").toHaveLength(1);
  expect(live[0]).toMatchObject(opts.legacyShapes ? { mode: "thermo", machine_profile_id: null } : { mode: "thermo", apilus_modality: "Picoflash", machine_profile_id: null, probe_key: "sterex-gold-two-piece-f3-short", primary_area: "Chin" });
  const copied = live[0]!;
  // What she then charted in it (saved): the lot with its confirmation, a hair count, a note and a chip.
  await sql(`update public.session_blocks set probe_lot_number='LOT-SYN-77', probe_lot_confirmed=true where id=$1`, [copied.id], f.actor);
  const e = await sql<{ id: string }>(`select id from public.electrolysis_entries where block_id=$1 and deleted_at is null`, [copied.id]);
  expect(e.length, "the copy wrote a legacy entry").toBeGreaterThan(0);
  await sql(`update public.electrolysis_entries set hairs_treated=12, comments='synthetic note', observation_chips='["Fine hair"]'::jsonb where block_id=$1`, [copied.id], f.actor);
  await page.goto(`/clients/${f.clientId}/sessions/${f.todaySessionId}`);
  await page.getByTestId(`edit-area-${copied.id}`).click({ timeout: T });
  await expect(modality(page)).toBeVisible({ timeout: T });
  return copied;
}
async function chooseMultiplex(page: Page) {
  await modality(page).selectOption("Multiplex");
  await expectInPlaceFields(page);
}
const formError = (page: Page) => page.getByRole("alert").filter({ hasText: /\S/ });
async function expectOneStructuredArea(f: Awaited<ReturnType<typeof seedCopy>>, copiedId: string) {
  // The create lands first and the retire follows inside the same action, so wait for the retire to settle before judging.
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at).length, { timeout: T, message: "the visit shows exactly one area" }).toBe(1);
  const all = await blocksOf(f.todaySessionId);
  const live = all.filter((b) => !b.deleted_at);
  expect(live, "the visit shows exactly one area").toHaveLength(1);
  expect(live[0]!.id).not.toBe(copiedId);
  expect(live[0]).toMatchObject({ mode: null, apilus_modality: null, machine_profile_id: XCELL, machine_mode_key: "multiplex", primary_area: "Chin", side: "left", probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "LOT-SYN-77", probe_lot_confirmed: true });
  const old = all.find((b) => b.id === copiedId)!;
  expect(old.deleted_at, "the copied legacy area is retired, not deleted").not.toBeNull();
  expect(await sql(`select 1 from public.electrolysis_entries where block_id=$1 and deleted_at is null`, [copiedId]), "no live entry hangs off the retired area (totals and exports read entries)").toHaveLength(0);
  expect(await sql(`select 1 from public.electrolysis_entries e join public.session_blocks b on b.id=e.block_id where e.session_id=$1 and e.deleted_at is null and b.deleted_at is not null`, [f.todaySessionId])).toHaveLength(0);
  return live[0]!;
}

test("a copied area: MultiPlex shows the fields in place, switching back restores, Save converts once; the source is untouched and nothing the practitioner entered is lost", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  const sourceBefore = await sourceDigest(f.previousSessionId);
  const copied = await copyIntoToday(page, f);

  // A SECOND pass on the copied area: the retire voids every pass.
  await sql(`insert into public.electrolysis_entries (id, session_id, block_id, area, areas, mode, thermolysis_intensity_percent, thermolysis_duration_seconds) select $1, session_id, block_id, area, areas, mode, 55, 3 from public.electrolysis_entries where block_id=$2 and deleted_at is null order by created_at limit 1`, [randomUUID(), copied.id], f.actor);
  await page.reload();
  await page.getByTestId(`edit-area-${copied.id}`).click({ timeout: T });
  const todayBefore = await sourceDigest(f.todaySessionId);

  // SELECTING MULTIPLEX WRITES NOTHING AND SHOWS THE FIELDS AT ONCE.
  const notes = page.locator("textarea").first();
  await expect(notes).toHaveValue("synthetic note");
  await notes.fill("synthetic note, edited before the switch");
  await shot(page, "01-copied-area-before");
  await chooseMultiplex(page);
  await shot(page, "02-multiplex-fields-in-place");
  expect(await sourceDigest(f.todaySessionId), "choosing MultiPlex changes nothing in the database").toBe(todayBefore);
  await expect(notes, "the unsaved note edit is kept across the selection").toHaveValue("synthetic note, edited before the switch");

  // SWITCH BACK: the original fields return, with what was typed; still nothing written.
  await modality(page).selectOption("Picoflash");
  await expect(page.getByTestId("machine-setting-draft")).toHaveCount(0);
  await expect(page.getByTestId("multiplex-inplace-summary")).toHaveCount(0);
  await expect(page.locator("label", { hasText: "Thermolysis duration" })).toBeVisible();
  await expect(notes).toHaveValue("synthetic note, edited before the switch");
  expect(await sourceDigest(f.todaySessionId), "switching back changes nothing in the database").toBe(todayBefore);

  // AGAIN, enter the MultiPlex readings, and SAVE: the one action that switches.
  await chooseMultiplex(page);
  await expect(notes).toHaveValue("synthetic note, edited before the switch");
  await fillMultiplex(page);
  await shot(page, "03-readings-entered");
  await page.getByTestId(SAVE).click({ timeout: T });
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at && b.machine_profile_id === XCELL).length, { timeout: T }).toBe(1);
  const fresh = await expectOneStructuredArea(f, copied.id);
  expect(fresh.sort_order, "the new area is appended; the existing create path assigns the position").toBeGreaterThan(copied.sort_order);
  const entry = await sql<{ hairs_treated: number | null; comments: string | null; observation_chips: string[] | null }>(`select hairs_treated, comments, observation_chips from public.electrolysis_entries where block_id=$1 and deleted_at is null`, [fresh.id]);
  expect(entry, "exactly one first pass on the new area").toHaveLength(1);
  expect(entry[0], "the hair count and chip were carried over and the EDITED note was saved once").toMatchObject({ hairs_treated: 12, comments: "synthetic note, edited before the switch", observation_chips: ["Fine hair"] });
  expect((await sql(`select area, laterality from public.session_block_areas where session_block_id=$1`, [fresh.id]))).toEqual([{ area: "Chin", laterality: "left" }]);

  // HISTORY: the earlier area's passes stay as voided rows with their readings and the switch's reason; nothing was deleted.
  const hist = await sql<{ n: number; reasons: string; kept: number }>(`select count(*)::int n, string_agg(distinct delete_reason, '|') reasons, count(*) filter (where thermolysis_intensity_percent is not null)::int kept from public.electrolysis_entries where block_id=$1 and deleted_at is not null`, [copied.id]);
  expect(hist[0]!.n, "both earlier passes remain as history").toBe(2);
  expect(hist[0]!.reasons).toMatch(/^Replaced by a MultiPlex area/);
  expect(hist[0]!.kept, "their readings are kept").toBe(2);

  // REOPEN: the values entered in place are intact.
  await expectReadingsOnCard(page, fresh.id);
  await shot(page, "04-reopened-values-intact");
  await expect(page.getByTestId(`area-section-${copied.id}`), "the retired area never renders").toHaveCount(0);
  expect(await sourceDigest(f.previousSessionId), "the source session's chart and readings are byte-unchanged").toBe(sourceBefore);
});

test("a failed create leaves the copied area exactly as it was; Save again then converts it", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  const copied = await copyIntoToday(page, f);
  const before = await sourceDigest(f.todaySessionId);
  // The database refuses any native area in this visit, for now (a test-only trigger on the throwaway local stack).
  const fn = `e2e_refuse_${randomUUID().slice(0, 8)}`;
  await sql(`create function public.${fn}() returns trigger language plpgsql as $$ begin if new.session_id = '${f.todaySessionId}' and new.machine_profile_id is not null then raise exception 'e2e: create refused'; end if; return new; end $$`);
  await sql(`create trigger ${fn} before insert or update on public.session_blocks for each row execute function public.${fn}()`);
  try {
    await chooseMultiplex(page);
    await fillMultiplex(page);
    await page.getByTestId(SAVE).click({ timeout: T });
    await expect(formError(page)).toBeVisible({ timeout: T });
    expect(await sourceDigest(f.todaySessionId), "nothing committed: the copied area is byte-unchanged").toBe(before);
  } finally {
    await sql(`drop trigger if exists ${fn} on public.session_blocks`);
    await sql(`drop function if exists public.${fn}()`);
  }
  await page.getByTestId(SAVE).click({ timeout: T }); // same form, same Save
  const fresh = await (async () => { await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at && b.machine_profile_id === XCELL).length, { timeout: T }).toBe(1); return expectOneStructuredArea(f, copied.id); })();
  await expectReadingsOnCard(page, fresh.id);
});

test("a retire that fails after the create, then Save again, leaves exactly one area and no second new one", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  const copied = await copyIntoToday(page, f);
  const fn = `e2e_hold_${randomUUID().slice(0, 8)}`;
  await sql(`create function public.${fn}() returns trigger language plpgsql as $$ begin if new.id = '${copied.id}' and new.deleted_at is not null and old.deleted_at is null then raise exception 'e2e: retire refused'; end if; return new; end $$`);
  await sql(`create trigger ${fn} before update on public.session_blocks for each row execute function public.${fn}()`);
  try {
    await chooseMultiplex(page);
    await fillMultiplex(page);
    await page.getByTestId(SAVE).click({ timeout: T });
    await expect(formError(page)).toContainText(/Press Save again to finish/, { timeout: T });
    const mid = await blocksOf(f.todaySessionId);
    expect(mid.filter((b) => b.machine_profile_id === XCELL), "the create committed once").toHaveLength(1);
  } finally {
    await sql(`drop trigger if exists ${fn} on public.session_blocks`);
    await sql(`drop function if exists public.${fn}()`);
  }
  await page.getByTestId(SAVE).click({ timeout: T }); // Save again: the same key, so no second area
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at).length, { timeout: T }).toBe(1);
  const fresh = await expectOneStructuredArea(f, copied.id);
  expect((await blocksOf(f.todaySessionId)).filter((b) => b.machine_profile_id === XCELL), "still one native area after the second Save").toHaveLength(1);
  // THE QUOTED `.or(deleted_at.is.null, delete_reason.eq."<reason>")` FILTER, on the real stack: the first Save voided the pass, so the second Save reaches the keyed create
  // only with the SAME readings if the filter matched the voided pass (a mismatch is refused by the create). The carried hair count and note prove it did.
  const carried = await sql<{ hairs_treated: number | null; comments: string | null }>(`select hairs_treated, comments from public.electrolysis_entries where session_id=$1 and block_id <> $2 and deleted_at is null`, [f.todaySessionId, copied.id]);
  expect(carried[0], "the second Save read this switch's own voided pass").toMatchObject({ hairs_treated: 12, comments: "synthetic note" });
  await expectReadingsOnCard(page, fresh.id);
});

test("an area that is already structured MultiPlex reopens and edits as before", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  await page.setViewportSize({ width: 810, height: 1080 });
  await loginByMagicLink(page, f.member.email);
  await page.goto(`/clients/${f.clientId}/sessions/${f.todaySessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await page.getByRole("button", { name: "Thermolysis", exact: true }).first().click();
  await modality(page).selectOption("Multiplex");
  await expect(inputs(page)).toHaveCount(7, { timeout: T });
  await expect(page.getByTestId("multiplex-convert-panel"), "a new area converts nothing").toHaveCount(0);
  await inputs(page).nth(0).fill("12");
  await inputs(page).nth(1).fill("1.85");
  await inputs(page).nth(2).fill("30");
  await inputs(page).nth(3).fill("0.033");
  await inputs(page).nth(4).fill("60");
  await inputs(page).nth(5).fill("3");
  await page.getByRole("button", { name: "Chin", exact: true }).click();
  await page.getByTestId("laterality-Chin-left").click();
  await page.getByTestId("save-treatment-area").click({ timeout: T });
  let live: Row[] = [];
  await expect.poll(async () => (live = (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at)).length, { timeout: T }).toBe(1);
  await page.reload();
  await page.getByTestId(`edit-area-${live[0]!.id}`).click({ timeout: T });
  // Reopened: the recorded captures are shown (they are permanent and read-only), the area keeps its machine identity, and the rest of the area edits as before.
  const editor = page.getByTestId(`area-section-${live[0]!.id}`);
  await expect(editor).toContainText("Slow thermolysis", { timeout: T });
  await expect(editor).toContainText(/Pulse count\s*3/);
  await expect(page.getByTestId("multiplex-convert-panel"), "an already-structured area is never offered a conversion").toHaveCount(0);
  await page.getByLabel("Minutes performed (optional)").fill("25");
  await page.getByTestId("save-treatment-area").click({ timeout: T });
  await expect.poll(async () => (await sql<{ m: string | null }>(`select minutes_performed::text as m from public.session_blocks where id=$1`, [live[0]!.id]))[0]?.m, { timeout: T }).toBe("25");
  await page.reload();
  await expect(page.getByTestId(`area-section-${live[0]!.id}`)).toContainText("1.85", { timeout: T });
  const after = (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at);
  expect(after, "editing never creates or retires an area").toHaveLength(1);
  expect(after[0]).toMatchObject({ id: live[0]!.id, machine_profile_id: XCELL, machine_mode_key: "multiplex" });
});

// ---- photos on the copied area (HON-8, Sam: refusing photo-bearing areas is not enough) ----------------------------------------------------------
// A photo's link to its area is immutable (0093), so the switch never moves or voids a photo: the old area's passes are voided, then the block alone is
// retired (never the 0123 area-remove, which voids block-scoped photos). The photo stays in this visit and on the client's Photos page, named for the area.
// SYNTHETIC photo rows (no storage object: this stack has no storage-api), so the checks are the row's bytes, the exact filter the visit's Photos section
// reads by (studio, client, session, not archived), and the client Photos page's area tag (rendered from the row; it needs no storage).
async function seedPhoto(studioId: string, clientId: string, sessionId: string, blockId: string, pracId: string) {
  const id = randomUUID();
  await sql(
    `insert into public.treatment_images (id, studio_id, client_id, session_id, session_block_id, storage_bucket, storage_path, original_filename, content_type, size_bytes, uploaded_by)
     values ($1,$2,$3,$4,$5,'treatment-images',$6,'synthetic.png','image/png',1024,$7)`,
    [id, studioId, clientId, sessionId, blockId, `${studioId}/${clientId}/${id}.png`, pracId],
  );
  return id;
}
const photoBytes = async (id: string) => (await sql<{ d: string }>(`select md5(to_jsonb(t)::text) as d from public.treatment_images t where id=$1`, [id]))[0]!.d;

async function photoFixture(page: Page) {
  const f = await seedCopy();
  const [{ id: pracId }] = await sql<{ id: string }>(`select id from public.practitioners where studio_id=$1 and user_id is not null order by created_at limit 1`, [f.s.studioId]);
  const copied = await copyIntoToday(page, f);
  const [src] = await blocksOf(f.previousSessionId);
  const photoId = await seedPhoto(f.s.studioId, f.clientId, f.todaySessionId, copied.id, pracId!);
  const sourcePhotoId = await seedPhoto(f.s.studioId, f.clientId, f.previousSessionId, src!.id, pracId!);
  return { f, copied, photoId, sourcePhotoId, before: { photo: await photoBytes(photoId), source: await photoBytes(sourcePhotoId) } };
}
async function expectPhotosKept(page: Page, p: Awaited<ReturnType<typeof photoFixture>>) {
  expect(await photoBytes(p.photoId), "the copied area's photo row is byte-unchanged (not voided, not re-pointed)").toBe(p.before.photo);
  expect(await photoBytes(p.sourcePhotoId), "the source session's photo is byte-unchanged").toBe(p.before.source);
  expect(
    await sql(`select 1 from public.treatment_images where studio_id=$1 and client_id=$2 and session_id=$3 and deleted_at is null`, [p.f.s.studioId, p.f.clientId, p.f.todaySessionId]),
    "the visit's photo list (read by studio, client and session) still holds it",
  ).toHaveLength(1);
  await page.goto(`/clients/${p.f.clientId}/images`);
  await expect(page.getByText(/Treatment area: .*Chin/).first(), "the client's Photos page still shows it, named for its area (the retired block still labels it)").toBeVisible({ timeout: T });
}

test("a copied area WITH a photo: the switch keeps the photo, and the new area saves and reopens", async ({ page }) => {
  test.setTimeout(300_000);
  const p = await photoFixture(page);
  await chooseMultiplex(page);
  await expect(page.getByTestId("multiplex-inplace-summary"), "the line says photos stay with the earlier area").toContainText(/Photos stay attached to the earlier area/);
  await fillMultiplex(page);
  await page.getByTestId(SAVE).click({ timeout: T });
  await expect.poll(async () => (await blocksOf(p.f.todaySessionId)).filter((b) => !b.deleted_at && b.machine_profile_id === XCELL).length, { timeout: T }).toBe(1);
  const fresh = await expectOneStructuredArea(p.f, p.copied.id);
  await expectReadingsOnCard(page, fresh.id);
  await shot(page, "05-copied-area-with-photo-converted");
  await expectPhotosKept(page, p);
  await shot(page, "06-client-photos-tab");
});

test("a copied area WITH a photo: a retire that fails after the passes are voided leaves a Finish offer on reopen, and Finish finishes with one area and the photo untouched", async ({ page }) => {
  test.setTimeout(300_000);
  const p = await photoFixture(page);
  const fn = `e2e_hold_${randomUUID().slice(0, 8)}`;
  await sql(`create function public.${fn}() returns trigger language plpgsql as $$ begin if new.id = '${p.copied.id}' and new.deleted_at is not null and old.deleted_at is null then raise exception 'e2e: retire refused'; end if; return new; end $$`);
  await sql(`create trigger ${fn} before update on public.session_blocks for each row execute function public.${fn}()`);
  try {
    await chooseMultiplex(page);
    await fillMultiplex(page);
    await page.getByTestId(SAVE).click({ timeout: T });
    await expect(formError(page)).toContainText(/Press Save again to finish/, { timeout: T });
    expect(await photoBytes(p.photoId), "the photo is untouched even in the partial state").toBe(p.before.photo);
    expect((await blocksOf(p.f.todaySessionId)).filter((b) => b.machine_profile_id === XCELL), "the create committed once").toHaveLength(1);
    // THE TAB IS CLOSED HERE: a brand-new page opens the visit again. The unfinished switch is found by itself and offered, never left as two silent areas.
    const reopened = await page.context().newPage();
    await reopened.setViewportSize({ width: 810, height: 1080 });
    await reopened.goto(`/clients/${p.f.clientId}/sessions/${p.f.todaySessionId}`);
    await expect(reopened.getByTestId("multiplex-convert-pending"), "the reopened visit offers to finish the switch").toBeVisible({ timeout: T });
    await expect(reopened.getByTestId(`area-section-${p.copied.id}`).getByTestId("multiplex-convert-pending")).toBeVisible();
    await reopened.close();
  } finally {
    await sql(`drop trigger if exists ${fn} on public.session_blocks`);
    await sql(`drop function if exists public.${fn}()`);
  }
  // Finish from a freshly opened visit (the closed-tab case): one press finishes the retire, makes no second area, and leaves the photo alone.
  await page.goto(`/clients/${p.f.clientId}/sessions/${p.f.todaySessionId}`);
  await page.getByTestId("multiplex-convert-pending-finish").click({ timeout: T });
  await expect(page.getByTestId("multiplex-finish-readings"), "the readings that will be retired are listed, read-only").toContainText(/Thermolysis/, { timeout: T });
  await expect(page.getByTestId("multiplex-finish-photos")).toContainText("1 photo is attached", { timeout: T });
  await page.getByTestId("multiplex-finish-confirm").click({ timeout: T });
  await expect(page.getByTestId("multiplex-convert-pending")).toHaveCount(0, { timeout: T });
  await expectOneStructuredArea(p.f, p.copied.id);
  expect((await blocksOf(p.f.todaySessionId)).filter((b) => b.machine_profile_id === XCELL), "still one native area").toHaveLength(1);
  await expectPhotosKept(page, p);
});

// ---- a genuine second MultiPlex area: no switch was ever started (Insurance P2) -----------------------------------------------------------------------
// The page cannot tell a look-alike from an interrupted switch, so it only OFFERS. The finish is retire-only (it never makes an area) and "Keep both areas" leaves
// the visit exactly as it was.
async function insertTwinOf(f: Awaited<ReturnType<typeof seedCopy>>, source: string, sortDelta: number): Promise<string> {
  const id = randomUUID();
  await sql(
    `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, probe_key, probe_brand, probe_material, probe_piece_type, probe_lot_number, probe_lot_confirmed, machine_profile_id, machine_mode_key)
     select $1, studio_id, session_id, sort_order + $4, primary_area, side, probe_key, probe_brand, probe_material, probe_piece_type, probe_lot_number, probe_lot_confirmed, $3, 'multiplex' from public.session_blocks where id=$2`,
    [id, source, XCELL, sortDelta],
    f.actor,
  );
  await sql(`insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order) values ($1,$2,$3,'Chin','left',0)`, [randomUUID(), f.s.studioId, id]);
  return id;
}
const recordConversion = (f: Awaited<ReturnType<typeof seedCopy>>, legacyId: string, newId: string) =>
  sql(`insert into public.treatment_area_create_claims (studio_id, session_id, idempotency_key, payload_digest, block_id) values ($1,$2,$3,$4,$5)`, [f.s.studioId, f.todaySessionId, `mpx-convert-${legacyId}`, "0123456789abcdef0123456789abcdef", newId]);

test("a deliberate look-alike MultiPlex area with NO conversion record is never offered anything: no banner, both areas stay", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  const copied = await copyIntoToday(page, f);
  const twinId = await insertTwinOf(f, copied.id, 1);
  expect((await blocksOf(f.todaySessionId)).length).toBe(2);
  await page.goto(`/clients/${f.clientId}/sessions/${f.todaySessionId}`);
  await expect(page.getByTestId(`area-section-${copied.id}`)).toBeVisible({ timeout: T });
  await expect(page.getByTestId(`area-section-${twinId}`)).toBeVisible({ timeout: T });
  await expect(page.getByTestId("multiplex-convert-pending"), "no record, no offer").toHaveCount(0);
  expect((await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at), "two live areas, unchanged").toHaveLength(2);
});

test("an interrupted switch found by its record: Keep both leaves two areas, Finish retires only the earlier one and never makes a third", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  const copied = await copyIntoToday(page, f);
  const twinId = await insertTwinOf(f, copied.id, 1);
  await recordConversion(f, copied.id, twinId);
  const total = async () => (await blocksOf(f.todaySessionId)).length;
  expect(await total()).toBe(2);

  await page.goto(`/clients/${f.clientId}/sessions/${f.todaySessionId}`);
  await expect(page.getByTestId(`area-section-${copied.id}`).getByTestId("multiplex-convert-pending")).toBeVisible({ timeout: T });
  await expect(page.getByTestId(`area-section-${twinId}`).getByTestId("multiplex-convert-pending"), "the MultiPlex area itself is never offered anything").toHaveCount(0);

  // KEEP BOTH: nothing changes, and the offer stays dismissed.
  await page.getByTestId("multiplex-keep-both").click();
  await expect(page.getByTestId("multiplex-convert-pending")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId(`area-section-${copied.id}`)).toBeVisible({ timeout: T });
  await expect(page.getByTestId("multiplex-convert-pending")).toHaveCount(0);
  expect((await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at), "two live areas, unchanged").toHaveLength(2);

  // FINISH (the offer returns once the dismissal is cleared): the earlier area is retired, the MultiPlex area stays, and still no third area.
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await page.getByTestId("multiplex-convert-pending-finish").click({ timeout: T });
  await expect(page.getByTestId("multiplex-finish-readings")).toContainText(/Thermolysis/, { timeout: T });
  await page.getByTestId("multiplex-finish-confirm").click();
  await expect(page.getByTestId(`area-section-${copied.id}`)).toHaveCount(0, { timeout: T });
  const live = (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at);
  expect(live.map((b) => b.id)).toEqual([twinId]);
  expect(await total(), "finishing never makes an area").toBe(2);
});

test("TWO identical copied areas, only the first switched: only the switched copy is offered Finish, and the other copy keeps its area and no offer", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  const copied = await copyIntoToday(page, f);
  // A second legacy area identical to the first (sorted after it), and the MultiPlex replacement of the FIRST (sorted last).
  const second = randomUUID();
  await sql(
    `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, probe_key, probe_brand, probe_material, probe_piece_type, probe_lot_number, probe_lot_confirmed, mode)
     select $1, studio_id, session_id, sort_order + 1, primary_area, side, probe_key, probe_brand, probe_material, probe_piece_type, probe_lot_number, probe_lot_confirmed, mode from public.session_blocks where id=$2`,
    [second, copied.id],
    f.actor,
  );
  await sql(`insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order) values ($1,$2,$3,'Chin','left',0)`, [randomUUID(), f.s.studioId, second]);
  const twinId = await insertTwinOf(f, second, 1);
  await recordConversion(f, copied.id, twinId);
  await page.goto(`/clients/${f.clientId}/sessions/${f.todaySessionId}`);
  await expect(page.getByTestId(`area-section-${copied.id}`).getByTestId("multiplex-convert-pending")).toBeVisible({ timeout: T });
  await expect(page.getByTestId(`area-section-${second}`)).toBeVisible({ timeout: T });
  await expect(page.getByTestId(`area-section-${second}`).getByTestId("multiplex-convert-pending"), "the unswitched copy is never offered Finish").toHaveCount(0);
  await page.getByTestId("multiplex-convert-pending-finish").click({ timeout: T });
  await page.getByTestId("multiplex-finish-confirm").click();
  await expect(page.getByTestId(`area-section-${copied.id}`)).toHaveCount(0, { timeout: T });
  expect((await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at).map((b) => b.id).sort()).toEqual([second, twinId].sort());
});

test("OLDER CHART shapes: areas only in primary_area/side, a probe typed as free text, and a pass with only intensity/duration. Copy from, then MultiPlex: the area and side carry, nothing is dropped silently", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  // Rewrite the SOURCE visit into the three legacy shapes BEFORE it is copied.
  await sql(`delete from public.session_block_areas where session_block_id in (select id from public.session_blocks where session_id=$1)`, [f.previousSessionId], f.actor);
  await sql(`update public.session_blocks set probe_key=null, probe_brand=null, probe_material=null, probe_piece_type=null, probe_shank=null, probe_size_value=null, probe_length=null, probe_label=null, probe_type='Sterex gold', probe_size='F3' where session_id=$1`, [f.previousSessionId], f.actor);
  await sql(`update public.electrolysis_entries set thermolysis_intensity_percent=null, thermolysis_duration_seconds=null, intensity=35, duration_seconds=2 where session_id=$1`, [f.previousSessionId], f.actor);
  const copied = await copyIntoToday(page, f, { legacyShapes: true });
  const [row] = await sql<{ primary_area: string | null }>(`select primary_area from public.session_blocks where id=$1`, [copied.id]);
  expect(row!.primary_area, "the copy kept the body area").toBe("Chin");
  await chooseMultiplex(page);
  await fillMultiplex(page);
  await page.getByTestId(SAVE).click({ timeout: T });
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at && b.machine_profile_id === XCELL).length, { timeout: T }).toBe(1);
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at).length, { timeout: T, message: "exactly one area" }).toBe(1);
  const live = (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at);
  expect(live, "exactly one area").toHaveLength(1);
  expect(live[0]).toMatchObject({ machine_profile_id: XCELL, machine_mode_key: "multiplex", primary_area: "Chin", side: "left" });
  expect((await sql(`select area, laterality from public.session_block_areas where session_block_id=$1`, [live[0]!.id])), "the body area and side carried").toEqual([{ area: "Chin", laterality: "left" }]);
  const old = await sql<{ intensity: number | null; delete_reason: string | null }>(`select intensity, delete_reason from public.electrolysis_entries where block_id=$1 and deleted_at is not null`, [copied.id]);
  expect(old.length, "the earlier pass is history, not deleted").toBeGreaterThan(0);
  expect(old[0]!.delete_reason).toMatch(/^Replaced by a MultiPlex area/);
  expect(await sql(`select 1 from public.electrolysis_entries where block_id=$1 and deleted_at is null`, [copied.id]), "no stranded live pass").toHaveLength(0);
});

// ---- Sam's acceptance bar: older charts, per-pass settings, interrupted switches on older shapes, unrelated history -----------------------------------------------

test("PER-PASS settings on an older chart: two passes with different mode, energy, minutes, frequency and probe text are all retired as history; the new slow, flash and pulse readings save and reopen", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  const copied = await copyIntoToday(page, f);
  // The area's own frequency is empty, and each pass carries its OWN settings (what entry-row shows per pass).
  await sql(`update public.session_blocks set machine_frequency=null where id=$1`, [copied.id], f.actor);
  await sql(`update public.electrolysis_entries set mode='thermo', apilus_modality='Picoflash', energy_level=12, machine_frequency='13.56 MHz', minutes_performed=15, probe_type='IBL', probe_size='SizeOne' where block_id=$1`, [copied.id], f.actor);
  await sql(`insert into public.electrolysis_entries (id, session_id, block_id, area, areas, mode, apilus_modality, energy_level, machine_frequency, minutes_performed, probe_type, probe_size, thermolysis_intensity_percent, thermolysis_duration_seconds) select $1, session_id, block_id, area, areas, 'blend', apilus_modality, 20, machine_frequency, 25, 'ITH', 'SizeTwo', 55, 3 from public.electrolysis_entries where block_id=$2 and deleted_at is null order by created_at limit 1`, [randomUUID(), copied.id], f.actor);
  await page.reload();
  await page.getByTestId(`edit-area-${copied.id}`).click({ timeout: T });
  await chooseMultiplex(page);
  await fillMultiplex(page);
  await page.getByTestId(SAVE).click({ timeout: T });
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at && b.machine_profile_id === XCELL).length, { timeout: T }).toBe(1);
  const fresh = await expectOneStructuredArea(f, copied.id);
  const hist = await sql<{ n: number }>(`select count(*)::int n from public.electrolysis_entries where block_id=$1 and deleted_at is not null and energy_level is not null`, [copied.id]);
  expect(hist[0]!.n, "both passes, each with its own settings, remain as history").toBe(2);
  await expectReadingsOnCard(page, fresh.id);
});

for (const [label, side, laterality] of [["side null", null, "not_applicable"], ["side center", "center", "midline"]] as const) {
  test(`INTERRUPTED switch on an older chart (primary_area only, ${label}): reopen shows the Finish banner, Finish leaves exactly one area, and an unrelated plain-deleted area keeps its labels`, async ({ page }) => {
    test.setTimeout(300_000);
    const f = await seedCopy();
    const copied = await copyIntoToday(page, f);
    // The older shape: the body area lives only in primary_area + side (no area rows).
    await sql(`delete from public.session_block_areas where session_block_id=$1`, [copied.id], f.actor);
    await sql(`update public.session_blocks set side=$2 where id=$1`, [copied.id, side], f.actor);
    // UNRELATED HISTORY: an area retired by the plain delete, with an orphan live pass and a pass voided for another reason.
    const otherId = randomUUID();
    await sql(
      `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, deleted_at, delete_reason)
       select $1, studio_id, session_id, 9, 'Lip', 'left', now(), 'Removed by the practitioner (plain delete)' from public.session_blocks where id=$2`,
      [otherId, copied.id],
      f.actor,
    );
    for (const [reason, deleted] of [[null, false], ["Entered in error (unrelated)", true]] as const) {
      await sql(
        `insert into public.electrolysis_entries (id, session_id, block_id, area, areas, mode, thermolysis_intensity_percent, thermolysis_duration_seconds, deleted_at, delete_reason)
         select $1, session_id, $3, area, areas, mode, 33, 2, ${deleted ? "now()" : "null"}, $4 from public.electrolysis_entries where block_id=$2 and deleted_at is null order by created_at limit 1`,
        [randomUUID(), copied.id, otherId, reason],
        f.actor,
      );
    }
    const unrelated = () => sql<{ k: string }>(`select 'b:' || coalesce(delete_reason,'-') || ':' || (deleted_at is not null)::text as k from public.session_blocks where id=$1 union all select 'e:' || coalesce(delete_reason,'-') || ':' || (deleted_at is not null)::text from public.electrolysis_entries where block_id=$1 order by 1`, [otherId]);
    const before = await unrelated();
    expect(before.length).toBe(3);

    await page.reload();
    await page.getByTestId(`edit-area-${copied.id}`).click({ timeout: T });
    const fn = `e2e_hold_${randomUUID().slice(0, 8)}`;
    await sql(`create function public.${fn}() returns trigger language plpgsql as $$ begin if new.id = '${copied.id}' and new.deleted_at is not null and old.deleted_at is null then raise exception 'e2e: retire refused'; end if; return new; end $$`);
    await sql(`create trigger ${fn} before update on public.session_blocks for each row execute function public.${fn}()`);
    try {
      await chooseMultiplex(page);
      await fillMultiplex(page);
      await page.getByTestId(SAVE).click({ timeout: T }); // a Save nearby the unrelated history
      await expect(formError(page)).toContainText(/Press Save again to finish/, { timeout: T });
      expect((await blocksOf(f.todaySessionId)).filter((b) => b.machine_profile_id === XCELL), "the create committed once").toHaveLength(1);
      const twinRows = await sql<{ area: string; laterality: string }>(`select area, laterality from public.session_block_areas where session_block_id in (select id from public.session_blocks where session_id=$1 and machine_profile_id=$2)`, [f.todaySessionId, XCELL]);
      expect(twinRows, "the new area stores the area the way the chart reads the older one").toEqual([{ area: "Chin", laterality }]);
    } finally {
      await sql(`drop trigger if exists ${fn} on public.session_blocks`);
      await sql(`drop function if exists public.${fn}()`);
    }
    // The tab is "closed": a fresh visit load finds the interrupted switch and offers Finish.
    await page.goto(`/clients/${f.clientId}/sessions/${f.todaySessionId}`);
    await expect(page.getByTestId(`area-section-${copied.id}`).getByTestId("multiplex-convert-pending"), "the Finish banner shows on an older chart").toBeVisible({ timeout: T });
    await page.getByTestId("multiplex-convert-pending-finish").click();
    await expect(page.getByTestId("multiplex-finish-carried")).toContainText("Chin");
    await page.getByTestId("multiplex-finish-confirm").click();
    await expect(page.getByTestId(`area-section-${copied.id}`)).toHaveCount(0, { timeout: T });
    const live = (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at);
    expect(live, "exactly one area").toHaveLength(1);
    expect(live[0]!.machine_profile_id).toBe(XCELL);
    expect(await sql(`select 1 from public.electrolysis_entries where block_id=$1 and deleted_at is null`, [copied.id]), "no stranded pass on the retired area").toHaveLength(0);
    expect(await unrelated(), "the unrelated plain-deleted area, its orphan pass and its voided pass keep their original labels").toEqual(before);
  });
}

test("a BLANK saved area (nothing recorded yet): Thermolysis -> Modality -> MultiPlex shows the fields in place, nothing is written until Save, and Save makes ONE MultiPlex area with the readings", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  await page.setViewportSize({ width: 810, height: 1080 });
  await loginByMagicLink(page, f.member.email);
  const blankId = randomUUID();
  await sql(`insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side) values ($1,$2,$3,1,'Chin','left')`, [blankId, f.s.studioId, f.todaySessionId], f.actor);
  await sql(`insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order) values ($1,$2,$3,'Chin','left',0)`, [randomUUID(), f.s.studioId, blankId], f.actor);
  await page.goto(`/clients/${f.clientId}/sessions/${f.todaySessionId}`);
  await page.getByTestId(`edit-area-${blankId}`).click({ timeout: T });
  await page.getByRole("button", { name: "Thermolysis", exact: true }).first().click({ timeout: T });
  const before = await sourceDigest(f.todaySessionId);
  await chooseMultiplex(page);
  await shot(page, "07-blank-area-multiplex-in-place");
  expect(await sourceDigest(f.todaySessionId), "choosing MultiPlex on a blank area writes nothing").toBe(before);
  // Back and again: the choice is repeatable and still writes nothing.
  await modality(page).selectOption("Picoflash");
  await expect(inputs(page)).toHaveCount(0);
  expect(await sourceDigest(f.todaySessionId)).toBe(before);
  await chooseMultiplex(page);
  await fillMultiplex(page);
  await page.getByTestId(SAVE).click({ timeout: T });
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at && b.machine_profile_id === XCELL).length, { timeout: T }).toBe(1);
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at).length, { timeout: T, message: "exactly one area" }).toBe(1);
  const live = (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at);
  expect(live[0]).toMatchObject({ machine_profile_id: XCELL, machine_mode_key: "multiplex", primary_area: "Chin", side: "left" });
  expect((await blocksOf(f.todaySessionId)).find((b) => b.id === blankId)!.deleted_at, "the blank area is retired").not.toBeNull();
  await expectReadingsOnCard(page, live[0]!.id);
});

// ---- SAM: edits to the body area, probe and lot in the same Save are committed WITH the switch (no "save those first") -----------------------------
// Recovery must not depend on the two areas still looking alike: the pair is identified by the conversion's own record (the keyed create's claim), so an interrupted Save
// with edited shape fields is retried in the same form (same key, no second area) or finished after a reload (the Finish offer).
const EDITED_PROBE = "sterex-gold-two-piece-f2-short";
const EDITED_LOT = "LOT-EDITED-99";
async function editShape(page: Page) {
  await page.getByRole("button", { name: "Cheeks", exact: true }).click({ timeout: T }); // a second body area
  await expect(page.getByTestId("area-row-Cheeks")).toBeVisible();
  await page.getByTestId("probe-change").click({ timeout: T }); // another probe
  await page.getByRole("button", { name: "F2 Short", exact: true }).click({ timeout: T });
  await page.getByTestId("probe-lot-input").fill(EDITED_LOT); // another lot
}
async function expectEditedArea(f: Awaited<ReturnType<typeof seedCopy>>, copiedId: string) {
  // The copied area is live until the switch finishes, so wait for the live area to BE the new one (a bare "one live area" is true before Save too).
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at).map((b) => b.id), { timeout: T, message: "exactly one live area, and it is the new one" }).toEqual([expect.not.stringMatching(copiedId)]);
  const all = await blocksOf(f.todaySessionId);
  const fresh = all.find((b) => !b.deleted_at)!;
  expect(fresh.id).not.toBe(copiedId);
  expect(fresh, "the MultiPlex area carries the edits made in the same Save").toMatchObject({ machine_profile_id: XCELL, machine_mode_key: "multiplex", probe_key: EDITED_PROBE, probe_lot_number: EDITED_LOT });
  const areas = await sql<{ area: string }>(`select area from public.session_block_areas where session_block_id=$1 order by area`, [fresh.id]);
  expect(areas.map((a) => a.area), "both body areas, the edit included").toEqual(["Cheeks", "Chin"]);
  expect(all.find((b) => b.id === copiedId)!.deleted_at, "the earlier area is retired").not.toBeNull();
  expect(await sql(`select 1 from public.electrolysis_entries where block_id=$1 and deleted_at is null`, [copiedId]), "no live pass hangs off the retired area").toHaveLength(0);
  return fresh;
}
const holdRetire = async (copiedId: string) => {
  const fn = `e2e_hold_${randomUUID().slice(0, 8)}`;
  await sql(`create function public.${fn}() returns trigger language plpgsql as $$ begin if new.id = '${copiedId}' and new.deleted_at is not null and old.deleted_at is null then raise exception 'e2e: retire refused'; end if; return new; end $$`);
  await sql(`create trigger ${fn} before update on public.session_blocks for each row execute function public.${fn}()`);
  return async () => {
    await sql(`drop trigger if exists ${fn} on public.session_blocks`);
    await sql(`drop function if exists public.${fn}()`);
  };
};

test("EDITED body area, probe and lot with MultiPlex readings: ONE Save commits them all together; reopen shows everything", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  const copied = await copyIntoToday(page, f);
  await chooseMultiplex(page);
  await editShape(page);
  await fillMultiplex(page);
  await shot(page, "08-edited-shape-and-readings");
  await page.getByTestId(SAVE).click({ timeout: T });
  const fresh = await expectEditedArea(f, copied.id);
  await expectReadingsOnCard(page, fresh.id);
  await expect(page.getByTestId(`area-section-${fresh.id}`)).toContainText("Cheeks");
  await expect(page.getByTestId(`area-section-${fresh.id}`)).toContainText(EDITED_LOT);
});

test("EDITED shape + an interrupted Save, RETRIED IN THE SAME FORM: the edits are kept, exactly one new area, the earlier one retired, the photo still on the earlier area", async ({ page }) => {
  test.setTimeout(300_000);
  const p = await photoFixture(page);
  const release = await holdRetire(p.copied.id);
  try {
    await chooseMultiplex(page);
    await editShape(page);
    await fillMultiplex(page);
    await page.getByTestId(SAVE).click({ timeout: T });
    await expect(formError(page)).toContainText(/Press Save again to finish/, { timeout: T });
    const mid = (await blocksOf(p.f.todaySessionId)).filter((b) => b.machine_profile_id === XCELL);
    expect(mid, "the create committed once, with the edits").toHaveLength(1);
    expect(mid[0]).toMatchObject({ probe_key: EDITED_PROBE, probe_lot_number: EDITED_LOT });
  } finally {
    await release();
  }
  await page.getByTestId(SAVE).click({ timeout: T }); // the same key: no second area
  const fresh = await expectEditedArea(p.f, p.copied.id);
  expect((await blocksOf(p.f.todaySessionId)).filter((b) => b.machine_profile_id === XCELL), "still one native area").toHaveLength(1);
  await expectReadingsOnCard(page, fresh.id);
  expect(await photoBytes(p.photoId), "the photo row is byte-unchanged, still on the earlier area").toBe(p.before.photo);
  expect((await sql<{ session_block_id: string }>(`select session_block_id from public.treatment_images where id=$1`, [p.photoId]))[0]!.session_block_id).toBe(p.copied.id);
  await expectPhotosKept(page, p);
});

test("EDITED shape + an interrupted Save, then a RELOAD: the Finish offer is found by the conversion's own record (the areas, probe and lot no longer match), and Finish keeps the edits", async ({ page }) => {
  test.setTimeout(300_000);
  const p = await photoFixture(page);
  const release = await holdRetire(p.copied.id);
  try {
    await chooseMultiplex(page);
    await editShape(page);
    await fillMultiplex(page);
    await page.getByTestId(SAVE).click({ timeout: T });
    await expect(formError(page)).toContainText(/Press Save again to finish/, { timeout: T });
    const reopened = await page.context().newPage(); // the tab is "closed": a fresh load of the visit
    await reopened.setViewportSize({ width: 810, height: 1080 });
    await reopened.goto(`/clients/${p.f.clientId}/sessions/${p.f.todaySessionId}`);
    await expect(reopened.getByTestId(`area-section-${p.copied.id}`).getByTestId("multiplex-convert-pending"), "found although area, probe and lot differ").toBeVisible({ timeout: T });
    await reopened.close();
  } finally {
    await release();
  }
  await page.goto(`/clients/${p.f.clientId}/sessions/${p.f.todaySessionId}`);
  await page.getByTestId("multiplex-convert-pending-finish").click({ timeout: T });
  await page.getByTestId("multiplex-finish-confirm").click({ timeout: T });
  await expect(page.getByTestId("multiplex-convert-pending")).toHaveCount(0, { timeout: T });
  const fresh = await expectEditedArea(p.f, p.copied.id);
  expect((await blocksOf(p.f.todaySessionId)).filter((b) => b.machine_profile_id === XCELL), "Finish made no second area").toHaveLength(1);
  await expectReadingsOnCard(page, fresh.id);
  await expectPhotosKept(page, p);
});

// ---- LABEL-ONLY MultiPlex (saved by an older version with only the Modality label): there is no change event, so the form must open ON the MultiPlex fields. -----
test("a saved area whose Modality already says MultiPlex (label only) opens on the MultiPlex fields; nothing is written until Save, and Save makes ONE MultiPlex area", async ({ page }) => {
  test.setTimeout(300_000);
  const f = await seedCopy();
  await page.setViewportSize({ width: 810, height: 1080 });
  await loginByMagicLink(page, f.member.email);
  const labelId = randomUUID();
  await sql(`insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, apilus_modality) values ($1,$2,$3,1,'Chin','left','Multiplex')`, [labelId, f.s.studioId, f.todaySessionId], f.actor);
  await sql(`insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order) values ($1,$2,$3,'Chin','left',0)`, [randomUUID(), f.s.studioId, labelId], f.actor);
  await page.goto(`/clients/${f.clientId}/sessions/${f.todaySessionId}`);
  const before = await sourceDigest(f.todaySessionId);
  await page.getByTestId(`edit-area-${labelId}`).click({ timeout: T });
  await expect(modality(page)).toHaveValue("Multiplex", { timeout: T });
  await expectInPlaceFields(page); // no change event was fired: the fields are there on open
  expect(await sourceDigest(f.todaySessionId), "opening it writes nothing").toBe(before);
  await fillMultiplex(page);
  await page.getByTestId(SAVE).click({ timeout: T });
  // The label-only area is the ONE live area until the switch finishes, so "one live area" alone is true at once: wait for the live area to be the native MultiPlex one.
  await expect.poll(async () => (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at).map((b) => b.machine_profile_id), { timeout: T, message: "exactly one area, and it is the MultiPlex one" }).toEqual([XCELL]);
  const live = (await blocksOf(f.todaySessionId)).filter((b) => !b.deleted_at);
  expect(live[0]).toMatchObject({ machine_profile_id: XCELL, machine_mode_key: "multiplex" });
  expect((await blocksOf(f.todaySessionId)).find((b) => b.id === labelId)!.deleted_at, "the label-only area is retired").not.toBeNull();
  await expectReadingsOnCard(page, live[0]!.id);
});

test("FIRST-EVER MultiPlex save (no registered machine), retire refused, a READING corrected, Save again: the correction is recorded against the replacement's own machine, one live area, no second machine made", async ({ page }) => {
  test.setTimeout(300_000);
  const p = await photoFixture(page);
  const machinesBefore = (await sql<{ n: number }>(`select count(*)::int n from public.studio_machines where studio_id=$1`, [p.f.s.studioId]))[0]!.n;
  const release = await holdRetire(p.copied.id);
  try {
    await chooseMultiplex(page);
    await fillMultiplex(page);
    await page.getByTestId(SAVE).click({ timeout: T });
    await expect(formError(page)).toContainText(/Press Save again to finish/, { timeout: T });
  } finally {
    await release();
  }
  const mid = (await blocksOf(p.f.todaySessionId)).filter((b) => b.machine_profile_id === XCELL);
  expect(mid, "the create committed once").toHaveLength(1);
  const machinesAfterCreate = (await sql<{ n: number }>(`select count(*)::int n from public.studio_machines where studio_id=$1`, [p.f.s.studioId]))[0]!.n;
  await expect(page.getByTestId(SAVE)).toBeEnabled({ timeout: T });
  await inputs(page).nth(0).fill("14"); // EL corrected between the partial and the retry
  await expect(inputs(page).nth(0)).toHaveValue("14");
  await page.getByTestId(SAVE).click({ timeout: T });
  await expect.poll(async () => (await blocksOf(p.f.todaySessionId)).filter((b) => !b.deleted_at).map((b) => b.id), { timeout: T, message: "one live area, the new one" }).toEqual([mid[0]!.id]);
  await expect.poll(async () => (await readingsOf(mid[0]!.id))["displayed_el"], { timeout: T, message: "the corrected EL is the current reading" }).toBe("14");
  expect((await blocksOf(p.f.todaySessionId)).filter((b) => b.machine_profile_id === XCELL), "never a second MultiPlex area").toHaveLength(1);
  const caps = await sql<{ studio_machine_id: string; revision: number }>(`select studio_machine_id, revision from public.treatment_setup_captures where session_block_id=$1 order by revision`, [mid[0]!.id]);
  expect(caps.length, "the first capture and the correction").toBe(2);
  const own = (await sql<{ studio_machine_id: string }>(`select studio_machine_id from public.session_blocks where id=$1`, [mid[0]!.id]))[0]!.studio_machine_id;
  expect(own, "the replacement has a machine").toBeTruthy();
  expect(new Set(caps.map((c) => c.studio_machine_id)), "both captures on the replacement's own machine").toEqual(new Set([own]));
  expect((await sql<{ n: number }>(`select count(*)::int n from public.studio_machines where studio_id=$1`, [p.f.s.studioId]))[0]!.n, "the retry made no machine").toBe(machinesAfterCreate);
  expect(machinesAfterCreate, "the create made at most the one placeholder").toBeLessThanOrEqual(machinesBefore + 1);
  await expectPhotosKept(page, p);
});

test("an interrupted Save, then a further EDIT (a lot typo fixed), then Save again: exactly ONE live MultiPlex area, holding the edit; the earlier area retired; the photo still on it", async ({ page }) => {
  test.setTimeout(300_000);
  const p = await photoFixture(page);
  const release = await holdRetire(p.copied.id);
  try {
    await chooseMultiplex(page);
    await editShape(page);
    await fillMultiplex(page);
    await page.getByTestId(SAVE).click({ timeout: T });
    await expect(formError(page)).toContainText(/Press Save again to finish/, { timeout: T });
  } finally {
    await release();
  }
  // The alert can show a tick before the form un-freezes; a person cannot type that fast, so wait for Save to be live before editing.
  await expect(page.getByTestId(SAVE)).toBeEnabled({ timeout: T });
  await page.getByTestId("probe-lot-input").fill("LOT-FIXED-77"); // the edit made between the partial and the retry
  await expect(page.getByTestId("probe-lot-input")).toHaveValue("LOT-FIXED-77");
  await page.getByTestId(SAVE).click({ timeout: T });
  await expect.poll(async () => (await blocksOf(p.f.todaySessionId)).filter((b) => !b.deleted_at).map((b) => b.id), { timeout: T, message: "one live area, the new one" }).toEqual([expect.not.stringMatching(p.copied.id)]);
  const all = await blocksOf(p.f.todaySessionId);
  expect(all.filter((b) => b.machine_profile_id === XCELL), "never a second MultiPlex area").toHaveLength(1);
  const fresh = all.find((b) => !b.deleted_at)!;
  expect(fresh, "the edit is on the one live replacement").toMatchObject({ probe_lot_number: "LOT-FIXED-77", probe_key: EDITED_PROBE });
  expect(all.find((b) => b.id === p.copied.id)!.deleted_at).not.toBeNull();
  await expectReadingsOnCard(page, fresh.id);
  expect((await sql<{ session_block_id: string }>(`select session_block_id from public.treatment_images where id=$1`, [p.photoId]))[0]!.session_block_id, "the photo stays on the earlier area").toBe(p.copied.id);
  await expectPhotosKept(page, p);
});
