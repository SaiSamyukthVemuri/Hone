import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eMember, sql } from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
import { planContractPublication } from "../lib/machines/contract-publication";
const T = 20_000;
async function noOverflow(page: Page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(sw, `no horizontal overflow (scrollWidth ${sw} vs clientWidth ${cw})`).toBeLessThanOrEqual(cw);
}
const blocksOf = (sessionId: string) =>
  sql<{ id: string; mode: string | null; machine_profile_id: string | null; studio_machine_id: string | null; machine_mode_key: string | null; energy_level: string | null }>(
    `select id, mode, machine_profile_id, studio_machine_id, machine_mode_key, energy_level::text as energy_level
       from public.session_blocks where session_id=$1 and deleted_at is null order by sort_order`,
    [sessionId],
  );
const readingCount = async (blockId: string) =>
  (await sql<{ n: number }>(`select count(*)::int as n from public.treatment_setup_readings where session_block_id=$1`, [blockId]))[0]!.n;
async function startSession(page: Page, clientId: string): Promise<string> {
  await page.goto(`/clients/${clientId}/sessions/new`);
  await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
  await page.waitForURL(/\/clients\/[^/]+\/sessions\/[0-9a-f-]{36}/, { timeout: T });
  return page.url().match(/sessions\/([0-9a-f-]{36})/)![1]!;
}
async function openPanel(page: Page) {
  await expect(page.getByTestId("machine-first-trigger")).toBeVisible({ timeout: T });
  await page.getByTestId("machine-first-open").click();
  await expect(page.getByTestId("machine-first-panel")).toBeVisible({ timeout: T });
}
async function seedStudio() {
  const seed = await seedE2eStudio();
  const member = await seedE2eMember(seed, { chartingView: "current" });
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`, [clientId, seed.studioId, `Synthetic Client ${seed.studioId.slice(0, 4)}`, `client-${seed.studioId.slice(0, 8)}@harness.local`]);
  for (const c of planContractPublication().publish) {
    await publishMachineContractFixture(c);
  }
  const unit = async (profileId: string, name: string, version = 3) => {
    const id = randomUUID();
    await sql(`insert into public.studio_machines (id, studio_id, machine_profile_id, machine_profile_version, display_name) values ($1,$2,$3,$4,$5)`, [id, seed.studioId, profileId, version, name]);
    return id;
  };
  const senior = await unit("dectro-apilus:senior-3g", "Senior (synthetic studio)");
  const junior = await unit("dectro-apilus:junior-3g", "Junior (synthetic studio)");
  const oldSession = randomUUID();
  await sql(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at) values ($1,$2,$3,(select id from public.practitioners where studio_id=$2 limit 1),'electrolysis', now() - interval '30 days')`, [oldSession, seed.studioId, clientId]);
  await sql(`insert into public.session_blocks (id, studio_id, session_id, sort_order, mode, energy_level, primary_area) values ($1,$2,$3,1,'thermo',7,'Upper lip')`, [randomUUID(), seed.studioId, oldSession]);
  const registerXcell = () => unit("dectro-apilus:xcell-pur", "xCell (synthetic studio)", 1);
  return { seed, member, clientId, senior, junior, registerXcell };
}
const entryNote = async (blockId: string) =>
  (await sql<{ comments: string | null }>(`select comments from public.electrolysis_entries where block_id=$1 order by created_at limit 1`, [blockId]))[0]?.comments ?? null;
const keyOf = async (blockId: string) =>
  (await sql<{ k: string | null }>(`select machine_mode_key as k from public.session_blocks where id=$1`, [blockId]))[0]!.k;
const CONFLICT = /changed elsewhere/i;
async function settleServerActions(page: import("@playwright/test").Page, action: () => Promise<unknown>): Promise<number> {
  let seen = 0;
  let inflight = 0;
  let lastActivity = Date.now();
  const isAction = (r: import("@playwright/test").Request) => r.method() === "POST" && r.headers()["next-action"] !== undefined;
  const onReq = (r: import("@playwright/test").Request) => { if (isAction(r)) { seen++; inflight++; lastActivity = Date.now(); } };
  const onDone = (r: import("@playwright/test").Request) => { if (isAction(r)) { inflight = Math.max(0, inflight - 1); lastActivity = Date.now(); } };
  page.on("request", onReq);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onDone);
  try {
    await action();
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (seen > 0 && inflight === 0 && Date.now() - lastActivity > 400) return seen;
      await page.waitForTimeout(100);
    }
    throw new Error(`no settled server action after the click (seen ${seen}, in flight ${inflight})`);
  } finally {
    page.off("request", onReq);
    page.off("requestfinished", onDone);
    page.off("requestfailed", onDone);
  }
}
for (const which of ["senior", "junior"] as const) {
  const [first, second] = which === "senior" ? ["flash", "microflash"] : ["flash", "blend"];
  test.describe(`mode change then block save, ${which} 3G, 1280`, () => {
    test.use({ viewport: { width: 1280, height: 800 } });
    async function savedArea(page: Page, s: Awaited<ReturnType<typeof seedStudio>>) {
      const unitId = which === "senior" ? s.senior : s.junior;
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await page.getByTestId("machine-select").selectOption(unitId);
      await expect(page.getByTestId("machine-chosen")).toBeVisible({ timeout: T });
      await page.getByTestId(`machine-mode-${first}`).click({ timeout: T });
      await page.getByRole("button", { name: "Chin", exact: true }).first().click({ timeout: T });
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      const blockId = blocks[0]!.id;
      await page.reload();
      await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await expect(page.getByTestId("machine-select")).toHaveValue(unitId, { timeout: T });
      return { blockId, sessionId };
    }
    test("a mode click, then a shared-field edit and Save, saves the value and shows no conflict", async ({ page }) => {
      const s = await seedStudio();
      const { blockId } = await savedArea(page, s);
      await page.getByTestId(`machine-mode-${second}`).click({ timeout: T });
      await expect.poll(() => keyOf(blockId), { timeout: T }).toBe(second);
      await page.getByTestId("additional-notes").fill("Synthetic note 321");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(() => entryNote(blockId), { timeout: T }).toBe("Synthetic note 321");
      await expect(page.getByText(CONFLICT)).toHaveCount(0);
      await page.reload();
      await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await page.getByTestId(`machine-mode-${first}`).click({ timeout: T });
      await expect.poll(() => keyOf(blockId), { timeout: T }).toBe(first);
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect(page.getByText(CONFLICT)).toHaveCount(0);
      expect(await entryNote(blockId)).toBe("Synthetic note 321");
    });
    test("F-1: recording a setting value on the saved area, then Save settings block, shows no conflict and keeps the typed value", async ({ page }) => {
      const s = await seedStudio();
      const { blockId } = await savedArea(page, s);
      const controls = page.locator('[data-testid^="reading-"]');
      await expect(controls.first()).toBeVisible({ timeout: T });
      for (let i = 0; i < (await controls.count()); i++) {
        const c = controls.nth(i);
        if ((await c.evaluate((el) => el.tagName)) === "SELECT") {
          const v = await c.locator("option").evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value).find((x) => x !== ""));
          if (v) await c.selectOption(v);
        } else await c.fill("5");
      }
      await page.getByTestId("machine-reading-save").click({ timeout: T });
      await expect(page.getByTestId("machine-reading-saved")).toBeVisible({ timeout: T });
      await page.getByTestId("additional-notes").fill("Synthetic note 321");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(() => entryNote(blockId), { timeout: T }).toBe("Synthetic note 321");
      await expect(page.getByText(CONFLICT)).toHaveCount(0);
    });
    async function pickThenRecordReading(page: Page, blockId: string) {
      await page.getByTestId(`machine-mode-${second}`).click({ timeout: T });
      await expect.poll(() => keyOf(blockId), { timeout: T }).toBe(second);
      await expect(page.getByTestId(`machine-mode-${second}`)).toHaveAttribute("aria-pressed", "true", { timeout: T });
      const controls = page.locator('[data-testid^="reading-"]');
      await expect(controls.first()).toBeVisible({ timeout: T });
      for (let i = 0; i < (await controls.count()); i++) {
        const c = controls.nth(i);
        if ((await c.evaluate((el) => el.tagName)) === "SELECT") {
          const v = await c.locator("option").evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value).find((x) => x !== ""));
          if (v) await c.selectOption(v);
        } else await c.fill("5");
      }
      await page.getByTestId("machine-reading-save").click({ timeout: T });
      await expect(page.getByTestId("machine-reading-saved")).toBeVisible({ timeout: T });
    }
    test("P-1: a pick, then a reading submission, then the block Save, in the SAME open editor, is accepted with no conflict", async ({ page }) => {
      const s = await seedStudio();
      const { blockId } = await savedArea(page, s);
      await pickThenRecordReading(page, blockId);
      await page.getByTestId("additional-notes").fill("Synthetic note 321");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(() => entryNote(blockId), { timeout: T }).toBe("Synthetic note 321");
      await expect(page.getByText(CONFLICT)).toHaveCount(0);
      expect(await keyOf(blockId)).toBe(second);
    });
    test("a settings submission, then Cancel and reopen, then the block Save, shows no conflict", async ({ page }) => {
      const s = await seedStudio();
      const { blockId } = await savedArea(page, s);
      const controls = page.locator('[data-testid^="reading-"]');
      await expect(controls.first()).toBeVisible({ timeout: T });
      for (let i = 0; i < (await controls.count()); i++) {
        const c = controls.nth(i);
        if ((await c.evaluate((el) => el.tagName)) === "SELECT") {
          const v = await c.locator("option").evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value).find((x) => x !== ""));
          if (v) await c.selectOption(v);
        } else await c.fill("5");
      }
      await page.getByTestId("machine-reading-save").click({ timeout: T });
      await expect(page.getByTestId("machine-reading-saved")).toBeVisible({ timeout: T });
      await page.getByTestId("cancel-treatment-area").click({ timeout: T });
      await expect(page.getByTestId("cancel-treatment-area")).toHaveCount(0, { timeout: T });
      await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await page.getByTestId("additional-notes").fill("Synthetic note 321");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(() => entryNote(blockId), { timeout: T }).toBe("Synthetic note 321");
      await expect(page.getByText(CONFLICT)).toHaveCount(0);
    });
    test("P-1 NEGATIVE CONTROL: a genuine edit from a second tab BETWEEN the reading and the block Save is still refused", async ({ page, context }) => {
      const s = await seedStudio();
      const { blockId, sessionId } = await savedArea(page, s);
      await pickThenRecordReading(page, blockId);
      const other = await context.newPage();
      await other.goto(`/clients/${s.clientId}/sessions/${sessionId}`);
      await other.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await other.getByTestId("additional-notes").fill("Synthetic note 111");
      await other.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(() => entryNote(blockId), { timeout: T }).toBe("Synthetic note 111");
      await page.getByTestId("additional-notes").fill("Synthetic note 222");
      await settleServerActions(page, () => page.getByTestId("save-treatment-area").click({ timeout: T }));
      await expect(page.getByText(CONFLICT).first()).toBeVisible({ timeout: T });
      expect(await entryNote(blockId), "the other tab's value stands").toBe("Synthetic note 111");
    });
    test("NEGATIVE CONTROL: a genuine edit from a second tab still conflicts, with or without a mode click in between", async ({ page, context }) => {
      const s = await seedStudio();
      const { blockId, sessionId } = await savedArea(page, s);
      const other = await context.newPage();
      await other.goto(`/clients/${s.clientId}/sessions/${sessionId}`);
      await other.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await other.getByTestId("additional-notes").fill("Synthetic note 111");
      await other.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(() => entryNote(blockId), { timeout: T }).toBe("Synthetic note 111");
      await page.getByTestId("additional-notes").fill("Synthetic note 222");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect(page.getByText(CONFLICT).first()).toBeVisible({ timeout: T });
      expect(await entryNote(blockId)).toBe("Synthetic note 111");
      await settleServerActions(page, () => page.getByTestId(`machine-mode-${second}`).click({ timeout: T }));
      await expect(page.getByText(CONFLICT).first()).toBeVisible({ timeout: T });
      expect(await keyOf(blockId), "the stale tab's mode click was refused, not written").toBe(first);
      await page.getByTestId("additional-notes").fill("Synthetic note 333");
      await settleServerActions(page, () => page.getByTestId("save-treatment-area").click({ timeout: T }));
      await expect(page.getByText(CONFLICT).first()).toBeVisible({ timeout: T });
      expect(await keyOf(blockId), "the stored mode after the final conflict").toBe(first);
      expect(await entryNote(blockId)).toBe("Synthetic note 111");
    });
  });
}
test.describe("a new session starts on the client's own last machine, 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  test("client B on Junior, client X on xCell: X's next session is xCell once the studio has one, B's is Junior", async ({ page }) => {
    const s = await seedStudio();
    await loginByMagicLink(page, s.member.email);
    const clientX = s.clientId;
    const clientB = randomUUID();
    await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`, [clientB, s.seed.studioId, "Synthetic Client B", `b-${clientB.slice(0, 6)}@harness.local`]);
    const chart = async (clientId: string, choose: string) => {
      const sessionId = await startSession(page, clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await page.getByTestId("machine-select").selectOption(choose);
      await page.getByRole("button", { name: "Chin", exact: true }).first().click({ timeout: T });
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(async () => (await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      await sql("update public.sessions set started_at=now()-interval '2 hours' where id=$1", [sessionId]);
    };
    await chart(clientB, s.junior);
    await chart(clientX, "legacy:xcell");
    await startSession(page, clientX);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await openPanel(page);
    await expect(page.getByTestId("machine-select"), "no xCell is registered: the practitioner's remembered Junior, never xCell").toHaveValue(s.junior, { timeout: T });
    await s.registerXcell();
    await page.reload();
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await openPanel(page);
    await expect(page.getByTestId("machine-select"), "X's own last machine wins over the remembered Junior").toHaveValue("legacy:xcell", { timeout: T });
    await startSession(page, clientB);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await openPanel(page);
    await expect(page.getByTestId("machine-select")).toHaveValue(s.junior, { timeout: T });
  });
});
