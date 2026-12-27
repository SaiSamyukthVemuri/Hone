import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eMember, sql } from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
import { planContractPublication } from "../lib/machines/contract-publication";
const T = 30_000;
test.beforeEach(({}, info: TestInfo) => { test.skip(info.project.name !== "webkit-ipad-multiplex", "runs in the webkit-ipad-multiplex project"); });
async function seed() {
  const s = await seedE2eStudio();
  const member = await seedE2eMember(s, { chartingView: "current" });
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`, [clientId, s.studioId, `Synthetic Client ${s.studioId.slice(0, 4)}`, `c-${s.studioId.slice(0, 8)}@example.test`]);
  for (const c of planContractPublication().publish.filter((p) => p.p_machine_profile_id === "dectro-apilus:xcell-pur")) {
    await publishMachineContractFixture(c);
  }
  return { s, member, clientId };
}
async function startSession(page: Page, clientId: string) {
  await page.goto(`/clients/${clientId}/sessions/new`);
  await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
  await page.waitForURL(/\/clients\/[^/]+\/sessions\/[0-9a-f-]{36}/, { timeout: T });
  return page.url().match(/sessions\/([0-9a-f-]{36})/)![1]!;
}
const modality = (page: Page) => page.getByTestId("modality-select");
const inputs = (page: Page) => page.getByTestId("machine-setting-draft").locator("input");
test("a brand-new area: MultiPlex shows the structured readings and reopens as structured MultiPlex", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 810, height: 1080 });
  const { member, clientId } = await seed();
  await loginByMagicLink(page, member.email);
  const sessionId = await startSession(page, clientId);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await page.getByRole("button", { name: "Thermolysis", exact: true }).first().click();
  await modality(page).selectOption("Multiplex");
  await expect(inputs(page)).toHaveCount(7, { timeout: T });
  await expect(page.getByTestId("reading-displayed_ul"), "no UL on new entry").toHaveCount(0);
  await expect(page.locator("label", { hasText: "Thermolysis intensity" }), "no legacy thermolysis box under MultiPlex").toHaveCount(0);
  await expect(page.getByTestId("multiplex-needs-new-area"), "a new area shows no notice").toHaveCount(0);
  await page.getByTestId("reading-displayed_el").fill("12");
  await page.getByTestId("reading-slow_thermolysis_duration").fill("1.85");
  await page.getByTestId("reading-slow_thermolysis_intensity").fill("30");
  await page.getByTestId("reading-snap_duration").fill("0.033");
  await page.getByTestId("reading-snap_intensity").fill("60");
  await page.getByTestId("reading-snap_count").fill("3");
  await page.getByRole("button", { name: "Chin", exact: true }).click();
  await page.getByTestId("laterality-Chin-left").click();
  await page.getByTestId("save-treatment-area").click({ timeout: T });
  let blocks: { id: string; mode: string | null; machine_profile_id: string | null; machine_mode_key: string | null }[] = [];
  await expect.poll(async () => (blocks = await sql(`select id, mode, machine_profile_id, machine_mode_key from public.session_blocks where session_id=$1 and deleted_at is null`, [sessionId])).length, { timeout: T }).toBe(1);
  expect(blocks[0], "saved as structured MultiPlex, no legacy mode").toMatchObject({ mode: null, machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex" });
  await page.reload();
  const card = page.getByTestId(`area-section-${blocks[0]!.id}`);
  await expect(card.getByTestId("machine-recorded-setups")).toBeVisible({ timeout: T });
  await expect(card).toContainText("1.85");
  await expect(card).toContainText("0.033");
  await expect(card).toContainText(/Pulse count\s*3/);
});
