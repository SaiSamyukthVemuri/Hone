import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eMember, sql } from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
import { planContractPublication } from "../lib/machines/contract-publication";
import { showMachinePanel } from "./helpers/machine-panel";
const DECLARE_NOTHING = (() => {}) as unknown as typeof test;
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
  await showMachinePanel(page, T);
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
async function traverse(page: Page, dir: "back" | "forward") {
  await (dir === "back" ? page.goBack({ timeout: 3000 }) : page.goForward({ timeout: 3000 })).catch(() => undefined);
}
for (const device of [
  { name: "desktop 1280", viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
  { name: "mobile 390", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
]) {
  test.describe(`one machine selector, ${device.name}`, () => {
    test.use({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });
    const narrowOnly: typeof test = device.name === "mobile 390" ? test : DECLARE_NOTHING;
    for (const which of ["senior", "junior"] as const) {
      const profile = which === "senior" ? "dectro-apilus:senior-3g" : "dectro-apilus:junior-3g";
      test(`${which} 3G: only its settings, a choice with NO value survives refresh, then values, then next session`, async ({ page }) => {
        const s = await seedStudio();
        const unitId = which === "senior" ? s.senior : s.junior;
        await loginByMagicLink(page, s.member.email);
        const sessionId = await startSession(page, s.clientId);
        await page.getByTestId("add-settings-block-cta").click({ timeout: T });
        await expect(page.getByText("Machine frequency")).toBeVisible({ timeout: T });
        await openPanel(page);
        const select = page.getByTestId("machine-select");
        await expect(page.locator("select[data-testid='machine-select']")).toHaveCount(1);
        const options = await select.locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
        expect(options).toContain(unitId);
        expect(options).toContain("legacy:xcell");
        await select.selectOption(unitId);
        await expect(page.getByTestId("machine-chosen")).toBeVisible({ timeout: T });
        await expect(page.getByText("Machine frequency")).toHaveCount(0);
        await expect(page.getByText("Energy level (EL)")).toHaveCount(0);
        await expect(page.getByText("Units of lye (UL)")).toHaveCount(0);
        await expect(page.getByText("Probe", { exact: true })).toHaveCount(1);
        await expect(page.getByText("Hairs treated")).toHaveCount(0);
        await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "unsaved");
        await noOverflow(page);
        await page.getByTestId("save-treatment-area").click({ timeout: T });
        let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
        await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
        const blockId = blocks[0]!.id;
        expect(blocks[0]).toMatchObject({ machine_profile_id: profile, studio_machine_id: unitId, mode: null, energy_level: null });
        expect(blocks[0]!.machine_mode_key, "a mode is saved with the machine").toBeTruthy();
        expect(await readingCount(blockId), "nothing was entered, so no reading exists").toBe(0);
        await page.reload();
        await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
        await expect(page.getByTestId("machine-select")).toHaveValue(unitId, { timeout: T });
        await expect(page.getByTestId("machine-chosen")).toBeVisible();
        await expect(page.getByText("Machine frequency")).toHaveCount(0);
        await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
        await noOverflow(page);
        await page.getByTestId("machine-select").selectOption("legacy:xcell");
        await expect(page.getByText("Machine frequency")).toBeVisible({ timeout: T });
        await expect.poll(async () => (await blocksOf(sessionId))[0]!.machine_profile_id, { timeout: T }).toBe("dectro-apilus:xcell");
        await page.getByTestId("machine-select").selectOption(unitId);
        await expect.poll(async () => (await blocksOf(sessionId))[0]!.studio_machine_id, { timeout: T }).toBe(unitId);
        await sql("update public.sessions set started_at=now()-interval '2 hours' where id=$1", [sessionId]);
        const next = await startSession(page, s.clientId);
        await page.getByTestId("add-settings-block-cta").click({ timeout: T });
        await openPanel(page);
        await expect(page.getByTestId("machine-select"), "three machines and no studio default: an earlier visit's machine is not carried over").toHaveValue("", { timeout: T });
        await page.getByTestId("machine-select").selectOption(unitId);
        await expect(page.getByTestId("machine-chosen")).toContainText(which === "senior" ? "Senior" : "Junior", { timeout: T });
        await expect(page.getByTestId("machine-change")).toBeVisible({ timeout: T });
        expect((await blocksOf(next)).length, "nothing is written for the new visit until it is entered").toBe(0);
        await noOverflow(page);
      });
    }
    test("the existing workflow: chosen in the same selector, its own fields, saved, restored, and old records read back unchanged", async ({ page }) => {
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await page.getByTestId("machine-select").selectOption("legacy:xcell");
      await expect(page.getByText("Machine frequency")).toBeVisible({ timeout: T });
      await page.getByRole("button", { name: "Thermolysis", exact: true }).click();
      await page.getByLabel("Energy level (EL)").fill("5");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      expect(blocks[0]).toMatchObject({ mode: "thermo", energy_level: "5", machine_profile_id: "dectro-apilus:xcell", studio_machine_id: null, machine_mode_key: null });
      expect(await readingCount(blocks[0]!.id)).toBe(0);
      await page.reload();
      await page.getByTestId(`edit-area-${blocks[0]!.id}`).click({ timeout: T });
      await expect(page.getByTestId("machine-select")).toHaveValue("legacy:xcell", { timeout: T });
      await expect(page.getByLabel("Energy level (EL)")).toHaveValue("5");
      await page.getByTestId("machine-select").selectOption(s.senior);
      await expect(page.getByText("Machine frequency")).toBeVisible();
      await expect(page.getByLabel("Energy level (EL)")).toHaveValue("5");
      expect((await blocksOf(sessionId))[0]).toMatchObject({ studio_machine_id: null, mode: "thermo", energy_level: "5" });
      const old = await sql<{ id: string; session_id: string }>(`select id, session_id from public.session_blocks where studio_id=$1 and machine_profile_id is null limit 1`, [s.seed.studioId]);
      await page.goto(`/clients/${s.clientId}/sessions/${old[0]!.session_id}`);
      await page.getByTestId(`edit-area-${old[0]!.id}`).click({ timeout: T });
      await expect(page.getByLabel("Energy level (EL)")).toHaveValue("7", { timeout: T });
      await expect(page.getByText("Machine frequency")).toBeVisible();
      await noOverflow(page);
    });
    narrowOnly("leaving with unsaved work asks first, in the app's own dialog", async ({ page }) => {
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await page.getByLabel("Energy level (EL)").fill("4");
      await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "unsaved");
      await page.evaluate(() => {
        const a = document.createElement("a");
        a.href = "/dashboard";
        a.id = "leave-probe";
        a.textContent = "Leave probe";
        document.body.appendChild(a);
      });
      await page.locator("#leave-probe").click();
      await expect(page.getByText("Leave without saving?")).toBeVisible({ timeout: T });
      await page.getByRole("button", { name: "Stay" }).click();
      await expect(page.getByText("Leave without saving?")).toHaveCount(0);
    });
    narrowOnly("Back and Forward with unsaved work: the prompt appears, Stay keeps the page, URL and typed data, and Leave arrives", async ({ page }) => {
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      await startSession(page, s.clientId);
      const form = new URL(page.url()).pathname;
      const go = (path: string) => page.evaluate((p) => (window as unknown as { next: { router: { push(p: string): void } } }).next.router.push(p), path);
      const at = async (path: string) => expect.poll(() => new URL(page.url()).pathname, { timeout: T }).toBe(path);
      await go("/dashboard");
      await at("/dashboard");
      await go(form);
      await at(form);
      await go("/dashboard");
      await at("/dashboard");
      await page.evaluate(() => history.back());
      await at(form);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await page.getByLabel("Energy level (EL)").fill("4");
      await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "unsaved");
      const stillHere = async () => {
        await expect(page.getByText("Leave without saving?")).toHaveCount(0);
        await at(form);
        await expect(page.getByLabel("Energy level (EL)")).toHaveValue("4");
        await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "unsaved");
      };
      const touch = () => page.getByLabel("Energy level (EL)").click();
      await touch();
      await traverse(page, "back");
      await expect(page.getByText("Leave without saving?")).toBeVisible({ timeout: T });
      await page.getByRole("button", { name: "Stay" }).click();
      await stillHere();
      await touch();
      await traverse(page, "forward");
      await expect(page.getByText("Leave without saving?")).toBeVisible({ timeout: T });
      await page.getByRole("button", { name: "Stay" }).click();
      await stillHere();
      await touch();
      await traverse(page, "back");
      await expect(page.getByText("Leave without saving?")).toBeVisible({ timeout: T });
      await page.getByRole("button", { name: "Stay" }).click();
      await stillHere();
      await touch();
      await traverse(page, "back");
      await expect(page.getByText("Leave without saving?")).toBeVisible({ timeout: T });
      await page.getByRole("button", { name: "Leave" }).click();
      await at("/dashboard");
      await page.waitForTimeout(1500);
      await expect(page.getByText("Leave without saving?")).toHaveCount(0);
      await at("/dashboard");
    });
    narrowOnly("legacy values typed before opening the panel survive an auto-resolved native machine", async ({ page }) => {
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      const first = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await page.getByTestId("machine-select").selectOption(s.senior);
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(async () => (await blocksOf(first)).length, { timeout: T }).toBe(1);
      await sql("update public.sessions set started_at=now()-interval '2 hours' where id=$1", [first]);
      await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await page.getByLabel("Energy level (EL)").fill("4");
      await openPanel(page);
      await expect(page.getByLabel("Energy level (EL)")).toHaveValue("4");
      await expect(page.getByTestId("machine-select")).toHaveValue("");
    });
    test("clearing a saved native area's machine is refused and the panel stays on it", async ({ page }) => {
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await page.getByTestId("machine-select").selectOption(s.senior);
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      await page.reload();
      await page.getByTestId(`edit-area-${blocks[0]!.id}`).click({ timeout: T });
      await expect(page.getByTestId("machine-select")).toHaveValue(s.senior, { timeout: T });
      await page.getByTestId("machine-select").selectOption("");
      await expect(page.getByTestId("machine-select")).toHaveValue(s.senior, { timeout: T });
      await expect(page.getByText("Machine frequency")).toHaveCount(0);
      expect((await blocksOf(sessionId))[0]).toMatchObject({ studio_machine_id: s.senior });
    });
    test("a refused native pick on a saved area keeps the typed legacy values", async ({ page }) => {
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await page.getByTestId("machine-select").selectOption("legacy:xcell");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      await page.reload();
      await page.getByTestId(`edit-area-${blocks[0]!.id}`).click({ timeout: T });
      await expect(page.getByTestId("machine-select")).toHaveValue("legacy:xcell", { timeout: T });
      await page.getByLabel("Energy level (EL)").fill("4");
      await sql("update public.session_blocks set updated_at = now() + interval '1 second' where id=$1", [blocks[0]!.id]);
      await page.getByTestId("machine-select").selectOption(s.senior);
      await expect(page.getByTestId("machine-select")).toHaveValue("legacy:xcell", { timeout: T });
      await expect(page.getByLabel("Energy level (EL)")).toHaveValue("4");
      expect((await blocksOf(sessionId))[0]).toMatchObject({ studio_machine_id: null });
    });
    test("native pick succeeds, a clear is refused, the area is saved, a stale second pick is refused: nothing legacy is submitted or stored", async ({ page }) => {
      const MARK = "9.87";
      const posts: string[] = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && r.headers()["next-action"]) posts.push(r.postData() ?? "");
      });
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await page.getByTestId("machine-select").selectOption("legacy:xcell");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      const blockId = blocks[0]!.id;
      const row = async () =>
        (await sql<{ updated_at: string; minutes: string | null; energy: string | null; mode: string | null; unit: string | null }>(
          `select updated_at::text as updated_at, minutes_performed::text as minutes, energy_level::text as energy, mode, studio_machine_id as unit from public.session_blocks where id=$1`,
          [blockId],
        ))[0]!;
      await page.reload();
      await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await expect(page.getByTestId("machine-select")).toHaveValue("legacy:xcell", { timeout: T });
      await page.getByLabel("Energy level (EL)").fill(MARK);
      await page.getByTestId("machine-select").selectOption(s.senior);
      await expect.poll(async () => (await row()).unit, { timeout: T }).toBe(s.senior);
      await expect(page.getByText("Machine frequency")).toHaveCount(0);
      await page.getByTestId("machine-select").selectOption("");
      await expect(page.getByTestId("machine-select")).toHaveValue(s.senior, { timeout: T });
      await expect(page.getByText("Machine frequency")).toHaveCount(0);
      const before = await row();
      await page.getByLabel("Minutes performed (optional)").fill("12");
      await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "unsaved");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
      await expect.poll(async () => (await row()).updated_at, { timeout: T }).not.toBe(before.updated_at);
      expect(await row()).toMatchObject({ unit: s.senior, minutes: "12", energy: null, mode: null });
      expect(posts.length, "server actions were observed").toBeGreaterThan(0);
      expect(posts.some((b) => b.includes(blockId)), "the bodies are readable: the save's own request names the block").toBe(true);
      for (const body of posts) expect(body).not.toContain(MARK);
      await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await expect(page.getByTestId("machine-select")).toHaveValue(s.senior, { timeout: T });
      await sql("update public.session_blocks set updated_at = now() + interval '1 second' where id=$1", [blockId]);
      await page.getByTestId("machine-select").selectOption(s.junior);
      await expect(page.getByTestId("machine-select")).toHaveValue(s.senior, { timeout: T });
      await expect(page.getByText("Machine frequency")).toHaveCount(0);
      expect(await row()).toMatchObject({ unit: s.senior, minutes: "12", energy: null, mode: null });
      for (const body of posts) expect(body).not.toContain(MARK);
    });
    narrowOnly("an automatically resolved machine clears the prefilled default frequency without calling the untouched form Unsaved", async ({ page }) => {
      const s = await seedStudio();
      await sql("update public.practitioners set default_machine_frequency='13.56 MHz' where studio_id=(select studio_id from public.clients where id=$1)", [s.clientId]);
      await loginByMagicLink(page, s.member.email);
      const first = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await page.getByTestId("machine-select").selectOption(s.junior);
      await expect(page.getByTestId("machine-chosen")).toBeVisible({ timeout: T });
      await page.getByRole("button", { name: "Chin", exact: true }).first().click({ timeout: T });
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(async () => (await blocksOf(first)).length, { timeout: T }).toBe(1);
      await sql("update public.sessions set started_at=now()-interval '2 hours' where id=$1", [first]);
      await sql("update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'");
      await sql("insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing", [s.seed.studioId]);
      await sql("update public.studio_machine_models set enabled = true where studio_id=$1 and model_id in ('dectro-apilus:senior-3g','dectro-apilus:junior-3g')", [s.seed.studioId]);
      await sql("insert into public.studio_machine_default (studio_id, model_id) values ($1,'dectro-apilus:senior-3g') on conflict (studio_id) do update set model_id = excluded.model_id", [s.seed.studioId]);
      const next = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await expect(page.getByTestId("machine-first-panel"), "with the switches on it opens by itself").toBeVisible({ timeout: T });
      await expect(page.getByTestId("machine-select"), "the studio default, not the Junior of the earlier visit").toHaveValue(s.senior, { timeout: T });
      await expect(page.getByText("Machine frequency")).toHaveCount(0);
      await expect(page.getByTestId("save-status"), "an untouched form has nothing to lose").toHaveCount(0);
      expect((await blocksOf(next)).length).toBe(0);
    });
    for (const variant of ["bare (nothing chosen)", "xCell Pur chosen, no values"] as const) {
      (variant === "bare (nothing chosen)" ? narrowOnly : test)(`${variant}: the answer to the area save is lost, Save again gives exactly ONE area`, async ({ page }) => {
        const s = await seedStudio();
        await loginByMagicLink(page, s.member.email);
        const sessionId = await startSession(page, s.clientId);
        await page.getByTestId("add-settings-block-cta").click({ timeout: T });
        if (variant !== "bare (nothing chosen)") {
          await openPanel(page);
          await page.getByTestId("machine-select").selectOption("legacy:xcell");
        }
        let lost = 0;
        await page.route("**/*", async (route) => {
          const r = route.request();
          if (lost === 0 && r.method() === "POST" && r.headers()["next-action"]) {
            lost++;
            await route.fetch();
            await route.abort("connectionreset");
            return;
          }
          await route.continue();
        });
        await page.getByTestId("save-treatment-area").click({ timeout: T });
        await expect.poll(() => lost, { timeout: T }).toBe(1);
        await expect(page.getByText(/Save status is not known\. This treatment area may have been saved\. Press Save again without changing anything/)).toBeVisible({ timeout: T });
        await expect.poll(async () => (await blocksOf(sessionId)).length, { timeout: T }, ).toBe(1);
        await page.getByTestId("save-treatment-area").click({ timeout: T });
        await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
        const after = await blocksOf(sessionId);
        expect(after.length, "exactly one area").toBe(1);
        if (variant !== "bare (nothing chosen)") expect(after[0]).toMatchObject({ machine_profile_id: "dectro-apilus:xcell" });
        await page.reload();
        expect((await blocksOf(sessionId)).length).toBe(1);
      });
    }
    narrowOnly("a client last charted on xCell Pur starts the next session with no machine chosen; a second area in the same visit stays on it, and a studio that charts on it starts there once its Machines settings are on", async ({ page }) => {
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      let next = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await expect(page.getByTestId("machine-select"), "the older no-identity record does not choose for a new visit").toHaveValue("", { timeout: T });
      await page.getByTestId("machine-select").selectOption("legacy:xcell");
      await expect(page.getByTestId("machine-legacy-chosen")).toBeVisible();
      await expect(page.getByLabel("Energy level (EL)")).toHaveValue("");
      expect((await blocksOf(next)).length, "nothing is written until she saves").toBe(0);
      await page.getByRole("button", { name: "Thermolysis", exact: true }).click();
      await page.getByLabel("Energy level (EL)").fill("5");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(async () => (await blocksOf(next)).length, { timeout: T }).toBe(1);
      await page.goto(`/clients/${s.clientId}/sessions/${next}`);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await expect(page.getByTestId("machine-select"), "this visit's machine carries to its next area").toHaveValue("legacy:xcell", { timeout: T });
      await sql("update public.sessions set started_at=now()-interval '2 hours' where id=$1", [next]);
      next = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await expect(page.getByTestId("machine-select"), "an earlier visit's machine is not carried, and one visit is no sign that this studio charts on it").toHaveValue("", { timeout: T });
      for (let visit = 1; visit <= 4; visit++) {
        const past = randomUUID();
        await sql(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at) values ($1,$2,$3,(select id from public.practitioners where studio_id=$2 limit 1),'electrolysis', now() - make_interval(days => $4))`, [past, s.seed.studioId, s.clientId, visit]);
        await sql(`insert into public.session_blocks (id, studio_id, session_id, sort_order, machine_profile_id, mode, energy_level, primary_area) values ($1,$2,$3,1,'dectro-apilus:xcell','thermo',5,'Chin')`, [randomUUID(), s.seed.studioId, past]);
      }
      await page.reload();
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      const [switches] = await sql<{ mode: string }>("select mode from public.platform_rollouts where key = 'machine_switches'");
      if (switches!.mode !== "all") {
        await expect(page.getByTestId("machine-select"), "without the Machines settings and a studio default she chooses, also after five visits").toHaveValue("", { timeout: T });
      }
      await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`);
      await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [s.seed.studioId]);
      await page.reload();
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await expect(page.getByTestId("machine-first-panel"), "with the Machines settings on, the panel opens by itself").toBeVisible({ timeout: T });
      await expect(page.getByTestId("machine-select"), "five visits on it: this studio charts on it").toHaveValue("legacy:xcell", { timeout: T });
      expect((await blocksOf(next)).length).toBe(0);
    });
    test("a SAVED xCell area with readings takes no native machine: the unit cannot be chosen, a forced pick writes nothing, the record is untouched", async ({ page }) => {
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      const old = await sql<{ id: string; session_id: string }>(`select id, session_id from public.session_blocks where studio_id=$1 and machine_profile_id is null limit 1`, [s.seed.studioId]);
      const before = (await blocksOf(old[0]!.session_id))[0]!;
      expect(before).toMatchObject({ mode: "thermo", energy_level: "7", machine_profile_id: null, studio_machine_id: null });
      await page.goto(`/clients/${s.clientId}/sessions/${old[0]!.session_id}`);
      await page.getByTestId(`edit-area-${old[0]!.id}`).click({ timeout: T });
      await expect(page.getByLabel("Energy level (EL)")).toHaveValue("7", { timeout: T });
      await openPanel(page);
      const select = page.getByTestId("machine-select");
      const optionDisabled = (value: string) => select.locator(`option[value="${value}"]`).evaluate((o) => (o as HTMLOptionElement).disabled);
      for (const unit of [s.senior, s.junior]) {
        expect(await optionDisabled(unit), "a native unit cannot be chosen on this area").toBe(true);
      }
      expect(await optionDisabled("legacy:xcell"), "xCell Pur can").toBe(false);
      await expect(page.getByTestId("machine-native-locked")).toBeVisible();
      await noOverflow(page);
      await page.evaluate((id) => {
        const el = document.querySelector<HTMLSelectElement>('[data-testid="machine-select"]')!;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, id);
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }, s.senior);
      await expect(page.getByText("This area already has Apilus xCell Pur readings").first()).toBeVisible({ timeout: T });
      await page.waitForTimeout(1500);
      const after = (await blocksOf(old[0]!.session_id))[0]!;
      expect(after, "no identity, no change to the record").toMatchObject({ mode: "thermo", energy_level: "7", machine_profile_id: null, studio_machine_id: null, machine_mode_key: null });
      expect(await readingCount(old[0]!.id)).toBe(0);
      await expect(select).not.toHaveValue(s.senior);
      await expect(page.getByLabel("Energy level (EL)")).toHaveValue("7");
      await expect(page.getByText("Machine frequency")).toBeVisible();
      await select.selectOption("legacy:xcell");
      await expect.poll(async () => (await blocksOf(old[0]!.session_id))[0]!.machine_profile_id, { timeout: T }).toBe("dectro-apilus:xcell");
      expect((await blocksOf(old[0]!.session_id))[0]).toMatchObject({ mode: "thermo", energy_level: "7", studio_machine_id: null });
    });
    test("a studio whose older areas name no machine, and with no registered unit, starts every area on its xCell", async ({ page }) => {
      const s = await seedStudio();
      await sql(`delete from public.studio_machines where studio_id=$1`, [s.seed.studioId]);
      await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`);
      await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [s.seed.studioId]);
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      const select = page.getByTestId("machine-select");
      await expect(page.getByTestId("machine-single"), "the only machine is chosen and shown as plain text, no registered unit is needed").toHaveText("Apilus xCell Pur", { timeout: T });
      await expect(select).toHaveCount(0);
      await expect(page.getByTestId("machine-legacy-chosen")).toBeVisible({ timeout: T });
      await expect(page.getByText("Machine frequency")).toBeVisible();
      await page.getByRole("button", { name: "Thermolysis", exact: true }).click();
      await page.getByLabel("Energy level (EL)").fill("5");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(async () => (await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      expect((await blocksOf(sessionId))[0]).toMatchObject({ machine_profile_id: "dectro-apilus:xcell", studio_machine_id: null, mode: "thermo", energy_level: "5" });
      await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await openPanel(page);
      await expect(page.getByTestId("machine-single"), "the next area starts on it too").toHaveText("Apilus xCell Pur", { timeout: T });
      await expect(select).toHaveCount(0);
      await noOverflow(page);
    });
    test("a saved native area whose unit was later retired keeps the legacy fields hidden and takes no legacy value on Save", async ({ page }) => {
      const s = await seedStudio();
      const mode = (await sql<{ mode_key: string }>(`select mode_key from public.machine_profile_mode_contract where machine_profile_id='dectro-apilus:senior-3g' order by mode_key limit 1`))[0]!.mode_key;
      const sessionId = randomUUID();
      const blockId = randomUUID();
      await sql(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at) values ($1,$2,$3,(select id from public.practitioners where studio_id=$2 limit 1),'electrolysis', now())`, [sessionId, s.seed.studioId, s.clientId]);
      await sql(`insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, machine_profile_id, studio_machine_id, machine_mode_key) values ($1,$2,$3,1,'Upper lip','dectro-apilus:senior-3g',$4,$5)`, [blockId, s.seed.studioId, sessionId, s.senior, mode]);
      await sql(`update public.studio_machines set retired_at = now() where id = $1`, [s.senior]);
      await loginByMagicLink(page, s.member.email);
      await page.goto(`/clients/${s.clientId}/sessions/${sessionId}`);
      await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await expect(page.getByTestId("machine-saved-unavailable")).toBeVisible({ timeout: T });
      for (const legacy of ["Machine frequency", "Energy level (EL)", "Units of lye (UL)"]) {
        await expect(page.getByText(legacy)).toHaveCount(0);
      }
      await noOverflow(page);
      await page.getByLabel("Hairs treated", { exact: true }).fill("12");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect.poll(async () => (await sql<{ n: number | null }>(`select (select hairs_treated from public.electrolysis_entries where block_id=$1 and deleted_at is null limit 1) as n`, [blockId]))[0]?.n, { timeout: T }).toBe(12);
      expect((await blocksOf(sessionId))[0], "no legacy value on the native area, identity unchanged").toMatchObject({ mode: null, energy_level: null, machine_profile_id: "dectro-apilus:senior-3g", studio_machine_id: s.senior, machine_mode_key: mode });
      const f = await sql<{ machine_frequency: string | null }>(`select machine_frequency from public.session_blocks where id=$1`, [blockId]);
      expect(f[0]!.machine_frequency).toBeNull();
    });
  });
}
