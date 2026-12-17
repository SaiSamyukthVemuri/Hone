import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { E2E_NOTE_DRAFTS_STUDIO_ID } from "./helpers/local-env";
import { seedE2eStudio, seedE2eMember, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
test.describe.configure({ mode: "serial" });
const T = 20_000;
let seed: E2eSeed;
let clientId: string;
let otherClientId: string;
test.beforeAll(async () => {
  const existing = await sql<{ owner_email: string; name: string }>(`select owner_email, name from public.studios where id = $1`, [E2E_NOTE_DRAFTS_STUDIO_ID]);
  if (existing.length === 1) {
    seed = { studioId: E2E_NOTE_DRAFTS_STUDIO_ID, ownerEmail: existing[0].owner_email, studioName: existing[0].name, runId: "rerun", slug: "", serviceName: "", clientName: "", clientEmail: "" } as E2eSeed;
  } else {
    seed = await seedE2eStudio(E2E_NOTE_DRAFTS_STUDIO_ID);
  }
  await sql(`insert into public.client_note_draft_enabled_studios (studio_id) values ($1) on conflict do nothing`, [E2E_NOTE_DRAFTS_STUDIO_ID]);
  const tag = Math.random().toString(36).slice(2, 8);
  const rows = await sql<{ id: string }>(
    `insert into public.clients (id, studio_id, name, email) values (gen_random_uuid(), $1, $2, $3), (gen_random_uuid(), $1, $4, $5) returning id`,
    [seed.studioId, `Synthetic Draft ${tag}`, `draft-${tag}@harness.local`, `Synthetic Other ${tag}`, `other-${tag}@harness.local`],
  );
  clientId = rows[0].id;
  otherClientId = rows[1].id;
});
const treatment = (id: string) => `/clients/${id}?tab=notes`;
const card = (page: Page, heading: string) => page.locator("section", { has: page.getByRole("heading", { name: heading }) });
// The Budget card reads as a summary until Edit; a restored budget draft opens it already editing.
async function openBudgetEditor(page: Page) {
  await expect(page.getByRole("heading", { name: "Budget", exact: true })).toBeVisible({ timeout: T });
  const edit = page.getByRole("button", { name: "Edit budget" });
  if ((await edit.count()) > 0) await edit.click();
  await expect(page.locator("#client-budget-notes")).toBeVisible({ timeout: T });
}
async function openNoteForm(page: Page, heading: string) {
  const c = card(page, heading);
  await c.getByRole("button", { name: "Add note" }).click();
  return c.locator("textarea[name=body]");
}
async function login(page: Page) {
  await loginAsOwner(page, seed);
}
test("each note type keeps the latest text across a section switch and a refresh, without pressing Save", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page);
  await page.goto(treatment(clientId));
  for (const [heading, text] of [
    ["Consultation notes", "consult draft text"],
    ["Skin & hair analysis", "skin draft text"],
  ] as const) {
    const box = await openNoteForm(page, heading);
    await box.fill(text);
    await expect(card(page, heading).getByText(/Draft saved \d\d:\d\d/)).toBeVisible({ timeout: T });
  }
  await openBudgetEditor(page);
  const budget = page.locator("#client-budget-notes");
  await budget.fill("budget draft text");
  await expect(page.locator("form", { has: page.locator("#client-budget-notes") }).getByText(/Draft saved \d\d:\d\d/)).toBeVisible({ timeout: T });
  await page.goto(`/clients/${clientId}?tab=overview`);
  await page.goto(treatment(clientId));
  await page.reload();
  await expect(card(page, "Consultation notes").locator("textarea[name=body]")).toHaveValue("consult draft text", { timeout: T });
  await expect(card(page, "Skin & hair analysis").locator("textarea[name=body]")).toHaveValue("skin draft text", { timeout: T });
  await expect(page.locator("#client-budget-notes")).toHaveValue("budget draft text", { timeout: T });
  await expect(page.getByText(/Draft restored \(saved \d\d:\d\d\)/).first()).toBeVisible();
});
test("a budget chip is a draft change: tap, switch away, come back, refresh, and it is still pressed without Save", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto(treatment(clientId));
  await openBudgetEditor(page);
  const form = page.locator("form", { has: page.locator("#client-budget-notes") });
  const chip = form.getByRole("button", { name: /^somewhat limited$/i });
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(form.getByText(/Draft saved \d\d:\d\d/)).toBeVisible({ timeout: T });
  await page.goto(`/clients/${clientId}?tab=overview`);
  await page.goto(treatment(clientId));
  await page.reload();
  await expect(page.locator("form", { has: page.locator("#client-budget-notes") }).getByRole("button", { name: /^somewhat limited$/i })).toHaveAttribute("aria-pressed", "true", { timeout: T });
  await expect(page.getByText(/Draft restored \(saved \d\d:\d\d\)/).first()).toBeVisible();
});
test("a failed save keeps the text and says so; Retry saves", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto(treatment(clientId));
  const restoredBanner = card(page, "Consultation notes").getByText(/Draft restored/);
  if (await restoredBanner.first().isVisible().catch(() => false)) {
    await card(page, "Consultation notes").getByRole("button", { name: "Discard draft" }).click();
    await expect(restoredBanner).toHaveCount(0, { timeout: T });
  }
  const box = card(page, "Consultation notes").locator("textarea[name=body]");
  if (!(await box.isVisible().catch(() => false))) await openNoteForm(page, "Consultation notes");
  let failing = true;
  await page.route("**/clients/**", async (route) => {
    if (failing && route.request().method() === "POST") return route.abort();
    return route.continue();
  });
  await box.fill("typed while offline");
  await expect(page.getByText("Couldn't save the draft. Your text is still here.").first()).toBeVisible({ timeout: T });
  await expect(box).toHaveValue("typed while offline");
  failing = false;
  await page.getByRole("button", { name: "Retry" }).first().click();
  await expect(page.getByText(/Draft saved \d\d:\d\d/).first()).toBeVisible({ timeout: T });
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
test("a lost response is retried without a false conflict", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto(treatment(clientId));
  const box = card(page, "Skin & hair analysis").locator("textarea[name=body]");
  if (!(await box.isVisible().catch(() => false))) await openNoteForm(page, "Skin & hair analysis");
  let dropped = false;
  await page.route("**/clients/**", async (route) => {
    if (!dropped && route.request().method() === "POST") {
      dropped = true;
      await route.fetch();
      return route.abort();
    }
    return route.continue();
  });
  await box.fill(`lost response ${Date.now()}`);
  await expect(page.getByText(/Draft saved \d\d:\d\d/).first()).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Another window changed this draft.")).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
test("switching clients never lands text in the other client", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto(treatment(clientId));
  const box = card(page, "Consultation notes").locator("textarea[name=body]");
  if (!(await box.isVisible().catch(() => false))) await openNoteForm(page, "Consultation notes");
  await box.fill("belongs to the first client");
  await page.goto(treatment(otherClientId));
  await expect(card(page, "Consultation notes")).toBeVisible({ timeout: T });
  await expect(page.locator("textarea[name=body]")).toHaveCount(0);
  const other = await sql<{ n: string }>(`select count(*)::text as n from public.client_note_drafts where client_id = $1`, [otherClientId]);
  expect(other[0].n, "nothing was stored under the other client").toBe("0");
  const mine = await sql<{ n: string }>(`select count(*)::text as n from public.client_note_drafts where client_id = $1 and kind = 'consultation'`, [clientId]);
  expect(Number(mine[0].n)).toBeGreaterThanOrEqual(1);
});
test("two tabs: the second tab's older draft conflicts instead of overwriting; Keep mine then saves", async ({ browser }) => {
  test.setTimeout(150_000);
  const ctx: BrowserContext = await browser.newContext();
  const a = await ctx.newPage();
  await login(a);
  await a.goto(treatment(clientId));
  const b = await ctx.newPage();
  await b.goto(treatment(clientId));
  const boxA = card(a, "Consultation notes").locator("textarea[name=body]");
  const boxB = card(b, "Consultation notes").locator("textarea[name=body]");
  if (!(await boxA.isVisible().catch(() => false))) await openNoteForm(a, "Consultation notes");
  await boxA.fill(`from tab A ${Date.now()}`);
  await expect(a.getByText(/Draft saved \d\d:\d\d/).first()).toBeVisible({ timeout: T });
  if (!(await boxB.isVisible().catch(() => false))) await openNoteForm(b, "Consultation notes");
  await boxB.fill("from tab B, older view");
  await expect(b.getByText("Another window changed this draft.")).toBeVisible({ timeout: T });
  await expect(boxB).toHaveValue("from tab B, older view");
  await b.getByRole("button", { name: "Keep mine" }).click();
  await expect(b.getByText(/Draft saved \d\d:\d\d/).first()).toBeVisible({ timeout: T });
  await ctx.close();
});
test("saving the real note clears the draft: nothing is restored afterwards and no draft text remains", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto(treatment(clientId));
  const box = card(page, "Consultation notes").locator("textarea[name=body]");
  if (!(await box.isVisible().catch(() => false))) await openNoteForm(page, "Consultation notes");
  const text = `final note ${Date.now()}`;
  await box.fill(text);
  await expect(page.getByText(/Draft saved \d\d:\d\d/).first()).toBeVisible({ timeout: T });
  await card(page, "Consultation notes").getByRole("button", { name: "Save note" }).click();
  await expect(card(page, "Consultation notes").locator("textarea[name=body]")).toHaveCount(0, { timeout: T });
  await expect(card(page, "Consultation notes").getByText(text).first()).toBeVisible({ timeout: T });
  const left = await sql<{ live: string }>(
    `select count(*) filter (where fields is not null)::text as live from public.client_note_drafts where client_id = $1 and kind = 'consultation' and practitioner_id is not null`,
    [clientId],
  );
  expect(left[0].live).toBe("0");
  await page.reload();
  await expect(card(page, "Consultation notes").getByText(/Draft restored/)).toHaveCount(0);
});
const goTab = (page: Page, label: string) =>
  page.getByRole("navigation", { name: "Client profile sections" }).getByText(label, { exact: true }).first().dispatchEvent("click");
const isSave = (route: { request(): { postData(): string | null } }) => (route.request().postData() ?? "").includes("expectedRevision");
test("P1: text typed while saves fail survives switching section and back, with the failure shown; it saves when the network returns", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page);
  await page.goto(treatment(clientId));
  const skin = card(page, "Skin & hair analysis");
  if (await skin.getByText(/Draft restored/).first().isVisible().catch(() => false)) {
    await skin.getByRole("button", { name: "Discard draft" }).click();
    await expect(skin.getByText(/Draft restored/)).toHaveCount(0, { timeout: T });
  }
  let failing = true;
  await page.route("**/clients/**", (route) => (failing && route.request().method() === "POST" && isSave(route) ? route.abort() : route.continue()));
  const box = card(page, "Skin & hair analysis").locator("textarea[name=body]");
  if (!(await box.isVisible().catch(() => false))) await openNoteForm(page, "Skin & hair analysis");
  const text = `typed during an outage ${Date.now()}`;
  await box.fill(text);
  await goTab(page, "Overview");
  await goTab(page, "Notes");
  const back = card(page, "Skin & hair analysis").locator("textarea[name=body]");
  await expect(back).toHaveValue(text, { timeout: T });
  await expect(card(page, "Skin & hair analysis").getByText("Couldn't save the draft. Your text is still here.")).toBeVisible({ timeout: 30_000 });
  failing = false;
  await card(page, "Skin & hair analysis").getByRole("button", { name: "Retry" }).click();
  await expect(card(page, "Skin & hair analysis").getByText(/Draft saved \d\d:\d\d/)).toBeVisible({ timeout: T });
  const rows = await sql<{ body: string }>(`select fields->>'body' as body from public.client_note_drafts where client_id = $1 and kind = 'skin_hair_analysis' and fields is not null`, [clientId]);
  expect(rows.map((r) => r.body)).toContain(text);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
test("P1: Discard while an autosave is in flight leaves NO draft behind", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto(treatment(clientId));
  const c = card(page, "Consultation notes");
  const box = c.locator("textarea[name=body]");
  if (!(await box.isVisible().catch(() => false))) await openNoteForm(page, "Consultation notes");
  await page.route("**/clients/**", async (route) => {
    if (route.request().method() === "POST" && isSave(route)) await new Promise((r) => setTimeout(r, 2500));
    return route.continue();
  });
  await box.fill(`discard me ${Date.now()}`);
  await expect(c.getByText("Saving draft…")).toBeVisible({ timeout: T });
  await c.getByRole("button", { name: "Discard draft" }).click();
  await expect(c.locator("textarea[name=body]")).toHaveValue("", { timeout: 30_000 });
  await page.waitForTimeout(4000);
  const live = await sql<{ n: string }>(`select count(*)::text as n from public.client_note_drafts where client_id = $1 and kind = 'consultation' and fields is not null`, [clientId]);
  expect(live[0].n).toBe("0");
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
test("P2: a Discard that fails keeps the editor and says so", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto(treatment(clientId));
  const c = card(page, "Consultation notes");
  const box = c.locator("textarea[name=body]");
  if (!(await box.isVisible().catch(() => false))) await openNoteForm(page, "Consultation notes");
  const text = `keep me ${Date.now()}`;
  await box.fill(text);
  await expect(c.getByText(/Draft saved \d\d:\d\d/)).toBeVisible({ timeout: T });
  await page.route("**/clients/**", (route) => (route.request().method() === "POST" && !isSave(route) ? route.abort() : route.continue()));
  await c.getByRole("button", { name: "Discard draft" }).click();
  await expect(c.getByText("Couldn't discard the draft. It is still saved.")).toBeVisible({ timeout: T });
  await expect(c.locator("textarea[name=body]")).toHaveValue(text);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
test("P2: Discard on the budget card does not start an autosave of the reset", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto(treatment(clientId));
  await openBudgetEditor(page);
  const form = page.locator("form", { has: page.locator("#client-budget-notes") });
  await form.getByRole("button", { name: /^somewhat limited$/i }).click();
  await expect(form.getByText(/Draft saved \d\d:\d\d/)).toBeVisible({ timeout: T });
  await form.getByRole("button", { name: "Discard draft" }).click();
  await expect(form.getByText(/Draft saved \d\d:\d\d/)).toHaveCount(0, { timeout: T });
  await page.waitForTimeout(4000);
  const live = await sql<{ n: string }>(`select count(*)::text as n from public.client_note_drafts where client_id = $1 and kind = 'budget' and fields is not null`, [clientId]);
  expect(live[0].n).toBe("0");
});
test("P2: Cancel then Add note reopens with the LATEST draft", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto(treatment(clientId));
  const c = card(page, "Skin & hair analysis");
  const box = c.locator("textarea[name=body]");
  if (!(await box.isVisible().catch(() => false))) await openNoteForm(page, "Skin & hair analysis");
  const first = `first ${Date.now()}`;
  await box.fill(first);
  await expect(c.getByText(/Draft saved \d\d:\d\d/)).toBeVisible({ timeout: T });
  const second = `${first} and more`;
  await box.fill(second);
  await c.getByRole("button", { name: "Cancel" }).click();
  await c.getByRole("button", { name: "Add note" }).click();
  await expect(c.locator("textarea[name=body]")).toHaveValue(second, { timeout: T });
});
test("P2: a revision whose note was revised elsewhere becomes read-only with Discard only; Discard asks first", async ({ page }) => {
  test.setTimeout(150_000);
  const tag = Math.random().toString(36).slice(2, 8);
  const own = await sql<{ id: string }>(`insert into public.clients (id, studio_id, name, email) values (gen_random_uuid(), $1, $2, $3) returning id`, [seed.studioId, `Synthetic Revise ${tag}`, `revise-${tag}@harness.local`]);
  const reviseClientId = own[0].id;
  const note = await sql<{ id: string; practitioner_id: string }>(
    `insert into public.client_clinical_notes (client_id, studio_id, practitioner_id, kind, body)
     select $1, $2, p.id, 'consultation', $3 from public.practitioners p where p.studio_id = $2 limit 1 returning id, practitioner_id`,
    [reviseClientId, seed.studioId, `base ${tag}`],
  );
  await login(page);
  await page.goto(treatment(reviseClientId));
  const c = card(page, "Consultation notes");
  await c.getByRole("button", { name: "Revise current" }).click();
  const box = c.locator("textarea[name=body]");
  const text = `revision text ${tag}`;
  await box.fill(text);
  await expect(c.getByText(/Draft saved \d\d:\d\d/)).toBeVisible({ timeout: T });
  await sql(`insert into public.client_clinical_notes (client_id, studio_id, practitioner_id, kind, body, supersedes_note_id) values ($1, $2, $3, 'consultation', $4, $5)`, [reviseClientId, seed.studioId, note[0].practitioner_id, `elsewhere ${tag}`, note[0].id]);
  await box.fill(`${text} more`);
  await expect(c.getByText(/This note was revised since you started this draft/)).toBeVisible({ timeout: 30_000 });
  await expect(c.getByRole("button", { name: "Keep as new draft" })).toHaveCount(0);
  await expect(c.locator("textarea[name=body]")).toHaveJSProperty("readOnly", true);
  await expect(c.locator("textarea[name=body]")).toHaveValue(`${text} more`);
  await c.getByRole("button", { name: "Discard draft" }).click();
  await expect(page.getByText("Discard this draft?")).toBeVisible();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(c.getByText(/This note was revised since you started this draft/)).toHaveCount(0, { timeout: T });
  const rows = await sql<{ target: string }>(`select target from public.client_note_drafts where client_id = $1 and kind = 'consultation' and fields->>'body' = $2`, [reviseClientId, `${text} more`]);
  expect(rows).toEqual([]);
});
async function softSignOut(page: Page) {
  const trigger = page.getByRole("button", { name: /^Open (account|navigation) menu$/ }).first();
  await trigger.click();
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await page.waitForURL(/\/login/, { timeout: T });
}
async function freshClient(): Promise<string> {
  const tag = Math.random().toString(36).slice(2, 8);
  const r = await sql<{ id: string }>(`insert into public.clients (id, studio_id, name, email) values (gen_random_uuid(), $1, $2, $3) returning id`, [seed.studioId, `Synthetic Identity ${tag}`, `identity-${tag}@harness.local`]);
  return r[0].id;
}
async function typeUnsentWhileSavesFail(page: Page, hold: { failing: boolean; attempts: number }, clientId: string) {
  page.on("request", (r) => {
    if (r.method() === "POST" && (r.postData() ?? "").includes("expectedRevision")) hold.attempts += 1;
  });
  await page.goto(treatment(clientId));
  const restoredBanner = card(page, "Consultation notes").getByText(/Draft restored/);
  if (await restoredBanner.first().isVisible().catch(() => false)) {
    await card(page, "Consultation notes").getByRole("button", { name: "Discard draft" }).click();
    await expect(restoredBanner).toHaveCount(0, { timeout: T });
  }
  const box = card(page, "Consultation notes").locator("textarea[name=body]");
  await expect(async () => {
    if (!(await box.isVisible())) await card(page, "Consultation notes").getByRole("button", { name: "Add note" }).click();
    await expect(box).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.route("**/clients/**", (route) => (hold.failing && route.request().method() === "POST" && isSave(route) ? route.abort() : route.continue()));
  await box.fill("PRACTITIONER A UNSENT CLINICAL TEXT");
  await expect(page.getByText("Couldn't save the draft. Your text is still here.").first()).toBeVisible({ timeout: T });
}
test("sign-out with an unsent draft: no background retry fires after the soft sign-out, and the next sign-in finds none of A's text", async ({ page }) => {
  test.setTimeout(240_000);
  const member = await seedE2eMember(seed);
  const clientId = await freshClient();
  await login(page);
  const hold = { failing: true, attempts: 0 };
  await typeUnsentWhileSavesFail(page, hold, clientId);
  const before = hold.attempts;
  await softSignOut(page);
  const atSignOut = hold.attempts;
  hold.failing = false;
  await page.waitForTimeout(9_000);
  expect(hold.attempts, "no draft save was attempted after sign-out").toBe(atSignOut);
  expect(before).toBeGreaterThan(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await loginByMagicLink(page, member.email);
  await page.goto(treatment(clientId));
  const b = await openNoteForm(page, "Consultation notes");
  await expect(b).toHaveValue("");
  await expect(page.getByText(/Draft restored/)).toHaveCount(0);
  const stored = await sql<{ n: string }>(`select count(*)::text as n from public.client_note_drafts where client_id = $1 and fields is not null`, [clientId]);
  expect(stored[0].n).toBe("0");
});
test("second tab signs A out and B in while tab 1 still holds A's unsent text: tab 1's retry stores nothing", async ({ browser }) => {
  test.setTimeout(240_000);
  const member = await seedE2eMember(seed);
  const clientId = await freshClient();
  const context: BrowserContext = await browser.newContext();
  const tab1 = await context.newPage();
  await loginAsOwner(tab1, seed);
  const hold = { failing: true, attempts: 0 };
  await typeUnsentWhileSavesFail(tab1, hold, clientId);
  const tab2 = await context.newPage();
  await tab2.goto(treatment(clientId));
  await softSignOut(tab2);
  await loginByMagicLink(tab2, member.email);
  await tab2.goto(treatment(clientId));
  const b = await openNoteForm(tab2, "Consultation notes");
  await expect(b).toHaveValue("");
  await expect(tab2.getByText(/Draft restored/)).toHaveCount(0);
  const attemptsBefore = hold.attempts;
  hold.failing = false;
  await tab1.getByRole("button", { name: "Retry" }).first().click();
  await expect.poll(() => hold.attempts, { timeout: T }).toBeGreaterThan(attemptsBefore);
  await tab1.waitForTimeout(3_000);
  const stored = await sql<{ n: string }>(`select count(*)::text as n from public.client_note_drafts where client_id = $1 and fields is not null`, [clientId]);
  expect(stored[0].n, "A's text was stored under no one").toBe("0");
  await expect(tab1.getByText(/Draft saved \d\d:\d\d/)).toHaveCount(0);
  await context.close();
});
