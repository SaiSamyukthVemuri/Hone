import { test, expect, type Page, type Locator } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eRepeatClientTwoAreas,
  getSessionBlocksWithFacts,
  getSessionBlockCount,
  getSessionContentDigest,
  getCopyOperationCount,
  bumpSourceBlockEnergy,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const T = 20_000;
const NOTHING_TO_COPY_TEXT = "There's nothing from a previous visit to copy here.";
function idempotencyKeyOf(body: string): string | null {
  const m = body.match(
    /idempotencyKey[^0-9a-f]{0,8}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
  );
  return m?.[1] ?? null;
}
function makeCounter() {
  let clicks = 0;
  return {
    get count() {
      return clicks;
    },
    async click(target: Locator) {
      clicks += 1;
      await target.click();
    },
  };
}
async function noOverflow(page: Page) {
  const [sw, cw] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(sw, `no horizontal overflow (${sw} vs ${cw})`).toBeLessThanOrEqual(cw);
}
test("ONE tap goes from repeat-client chart to typing today's facts; setup copies, outcomes do not @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio(undefined, { chartingView: "current" });
  const { clientId, todaySessionId, previousSessionId } =
    await seedE2eRepeatClientTwoAreas(seed);
  await loginAsOwner(page, seed);
  const url = `/clients/${clientId}/sessions/${todaySessionId}`;
  const tap = makeCounter();
  const historyBefore = await getSessionContentDigest(previousSessionId);
  await test.step("the repeat client's empty chart leads with the fast path", async () => {
    await page.goto(url);
    await expect(page.getByTestId("copy-previous-fast-start")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("copy-previous-fast-start")).toHaveText(
      /Start from last session/,
    );
    await expect(page.getByTestId("copy-previous-preview")).toHaveText(/Preview first/);
    await expect(page.getByTestId("copy-previous-idle-source-date")).toContainText(
      /From the visit on/,
    );
    expect(await getSessionBlockCount(todaySessionId)).toBe(0);
    await noOverflow(page);
  });
  const minutes = page.getByLabel("Minutes performed (optional)");
  const hairs = page.getByLabel("Hairs treated");
  await test.step("ONE tap lands directly in today's editor — no preview, no reopen", async () => {
    await tap.click(page.getByTestId("copy-previous-fast-start"));
    await expect(minutes).toBeVisible({ timeout: T });
    await expect(hairs).toBeVisible();
    await expect(page.getByTestId("save-treatment-area")).toBeVisible();
    expect(tap.count, "taps from open chart to typing today's facts").toBe(1);
    await expect(page.getByTestId("copy-previous-preview-panel")).toHaveCount(0);
    await expect(page.getByTestId("copy-previous-fast-start")).toHaveCount(0);
    const blocks = await getSessionBlocksWithFacts(todaySessionId);
    expect(blocks).toHaveLength(2);
    const landing = blocks[0];
    await expect(page.getByTestId(`edit-area-${landing.id}`)).toHaveCount(0);
    await expect(page.getByTestId(`area-section-${landing.id}`)).toHaveAttribute(
      "data-editing",
      "true",
    );
    expect(new URL(page.url()).pathname).toBe(url);
    await noOverflow(page);
  });
  await test.step("the copy brought BOTH areas forward, with their own settings", async () => {
    const blocks = await getSessionBlocksWithFacts(todaySessionId);
    expect(blocks.map((b) => b.primary_area)).toEqual(["Chin", "Upper lip"]);
    expect(blocks.map((b) => b.side)).toEqual(["left", "bilateral"]);
    expect(blocks.map((b) => Number(b.energy_level))).toEqual([11, 24]);
    expect(blocks.map((b) => b.machine_frequency)).toEqual(["13.56 MHz", "27.12 MHz"]);
    expect(blocks.map((b) => b.thermolysis_intensity_percent)).toEqual([44, 44]);
    expect(blocks[0].sort_order).toBe(1);
    expect(blocks[0].primary_area).toBe("Chin");
  });
  await test.step("today's clinical facts start BLANK — nothing was manufactured", async () => {
    await expect(minutes).toHaveValue("");
    await expect(hairs).toHaveValue("");
    await expect(page.getByTestId("additional-notes")).toHaveValue("");
    await expect(page.getByTestId("obs-chip-Coarse hair")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    for (const b of await getSessionBlocksWithFacts(todaySessionId)) {
      expect(b.minutes_performed).toBeNull();
      expect(b.hairs_treated).toBeNull();
      expect(b.comments).toBeNull();
      expect(b.tolerance_rating).toBeNull();
      expect(b.reaction_type).toBeNull();
      expect(b.reaction_notes).toBeNull();
      expect(b.caution_for_next_session).toBe(false);
      expect(b.caution_note).toBeNull();
      expect(b.observation_chips ?? []).toEqual([]);
    }
  });
  await test.step("she types TODAY'S facts and saves", async () => {
    await minutes.fill("12");
    await hairs.fill("140");
    await tap.click(page.getByTestId("obs-chip-Fine hair"));
    await page.getByTestId("additional-notes").fill("settled quickly today");
    await tap.click(page.getByTestId("save-treatment-area"));
    await expect
      .poll(async () => (await getSessionBlocksWithFacts(todaySessionId))[0].minutes_performed, {
        timeout: T,
      })
      .toBe(12);
  });
  await test.step("today's record holds TODAY'S facts, on the area she edited only", async () => {
    const blocks = await getSessionBlocksWithFacts(todaySessionId);
    expect(blocks[0].minutes_performed).toBe(12);
    expect(blocks[0].hairs_treated).toBe(140);
    expect(blocks[0].comments).toBe("settled quickly today");
    expect(blocks[0].observation_chips).toEqual(["Fine hair"]);
    expect(blocks[0].primary_area).toBe("Chin");
    expect(Number(blocks[0].energy_level)).toBe(11);
    expect(blocks[0].machine_frequency).toBe("13.56 MHz");
    expect(blocks[1].primary_area).toBe("Upper lip");
    expect(blocks[1].minutes_performed).toBeNull();
    expect(blocks[1].hairs_treated).toBeNull();
  });
  await test.step("the HISTORICAL visit is byte-identical — Treatment Memory was not rewritten", async () => {
    expect(await getSessionContentDigest(previousSessionId)).toBe(historyBefore);
    const prev = await getSessionBlocksWithFacts(previousSessionId);
    expect(prev).toHaveLength(2);
    expect(prev[0].minutes_performed).toBe(19);
    expect(prev[0].hairs_treated).toBe(71);
    expect(prev[0].comments).toBe("last visit narrative");
    expect(prev[0].observation_chips).toEqual(["Coarse hair"]);
  });
  await test.step("exactly ONE copy operation was ever committed", async () => {
    expect(await getCopyOperationCount(todaySessionId)).toBe(1);
  });
});
test("a double tap on the fast path does not duplicate the copied setup @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio(undefined, { chartingView: "current" });
  const { clientId, todaySessionId } = await seedE2eRepeatClientTwoAreas(seed);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/sessions/${todaySessionId}`);
  const cta = page.getByTestId("copy-previous-fast-start");
  await expect(cta).toBeVisible({ timeout: T });
  await cta.dispatchEvent("click");
  await cta.dispatchEvent("click");
  await expect
    .poll(() => getSessionBlockCount(todaySessionId), { timeout: T })
    .toBe(2);
  await expect(page.locator('[data-testid^="area-section-"][data-editing="true"]')).toHaveCount(1, { timeout: T });
  await expect(page.getByTestId("save-treatment-area")).toHaveCount(1, { timeout: T });
  await expect(page.getByTestId("save-treatment-area")).toBeVisible({ timeout: T });
  expect(await getSessionBlockCount(todaySessionId)).toBe(2);
  expect(await getCopyOperationCount(todaySessionId)).toBe(1);
});
test("the fast path refuses a source that changed under it, and writes nothing @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio(undefined, { chartingView: "current" });
  const { clientId, todaySessionId, previousSessionId } =
    await seedE2eRepeatClientTwoAreas(seed);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/sessions/${todaySessionId}`);
  await expect(page.getByTestId("copy-previous-fast-start")).toBeVisible({ timeout: T });
  let released: (() => void) | null = null;
  const editDone = new Promise<void>((resolve) => {
    released = resolve;
  });
  let held = false;
  await page.route("**/clients/**/sessions/**", async (route, request) => {
    const isCommit =
      request.method() === "POST" &&
      (request.postData() ?? "").includes("idempotencyKey");
    if (isCommit && !held) {
      held = true;
      await editDone;
    }
    await route.continue();
  });
  await page.getByTestId("copy-previous-fast-start").click();
  await expect
    .poll(() => held, { timeout: T, message: "the commit request was never identified" })
    .toBe(true);
  await bumpSourceBlockEnergy(previousSessionId);
  released!();
  const alert = page.getByRole("alert").filter({ hasText: /previous visit|try again/i });
  await expect(alert.first()).toBeVisible({ timeout: T });
  const text = (await alert.first().textContent()) ?? "";
  expect(text).not.toMatch(/HN0\d\d|SQLSTATE|constraint|relation|session_copy_operations/i);
  expect(await getSessionBlockCount(todaySessionId)).toBe(0);
  expect(await getCopyOperationCount(todaySessionId)).toBe(0);
});
test("a LOST COMMIT RESPONSE replays the same governed request instead of re-reading the target @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio(undefined, { chartingView: "current" });
  const { clientId, todaySessionId } = await seedE2eRepeatClientTwoAreas(seed);
  await loginAsOwner(page, seed);
  const url = `/clients/${clientId}/sessions/${todaySessionId}`;
  const posts: Array<{ kind: "commit" | "read"; body: string }> = [];
  page.on("request", (r) => {
    if (r.method() !== "POST") return;
    if (!r.url().includes(`/sessions/${todaySessionId}`)) return;
    const body = r.postData() ?? "";
    posts.push({ kind: body.includes("idempotencyKey") ? "commit" : "read", body });
  });
  let dropped = false;
  await page.route("**/clients/**/sessions/**", async (route, request) => {
    const isCommit =
      request.method() === "POST" && (request.postData() ?? "").includes("idempotencyKey");
    if (isCommit && !dropped) {
      dropped = true;
      await route.fetch();
      await route.abort("connectionfailed");
      return;
    }
    await route.continue();
  });
  await page.goto(url);
  await expect(page.getByTestId("copy-previous-fast-start")).toBeVisible({ timeout: T });
  await test.step("attempt 1: the write lands, the response does not", async () => {
    await page.getByTestId("copy-previous-fast-start").click();
    const ambiguous = page.getByTestId("copy-previous-ambiguous");
    await expect(ambiguous).toBeVisible({ timeout: T });
    await expect(ambiguous).toContainText(
      /couldn't confirm whether the setup was added/i,
    );
    await expect(ambiguous).not.toContainText(/nothing was (saved|added|written)/i);
    await expect(page.getByText(NOTHING_TO_COPY_TEXT)).toHaveCount(0);
    await expect.poll(() => getSessionBlockCount(todaySessionId), { timeout: T }).toBe(2);
    expect(await getCopyOperationCount(todaySessionId)).toBe(1);
  });
  const firstCommit = posts.find((p) => p.kind === "commit");
  expect(firstCommit, "attempt 1 issued a commit").toBeTruthy();
  const markIndex = posts.length;
  await test.step("attempt 2: the SAME request is replayed, with no source re-read", async () => {
    await page.getByTestId("copy-previous-fast-start").click();
    await expect(page.locator('[data-testid^="area-section-"][data-editing="true"]')).toHaveCount(1, { timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(1, { timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toBeVisible({ timeout: T });
    await expect(page.getByLabel("Minutes performed (optional)")).toHaveValue("");
    const after = posts.slice(markIndex);
    expect(after.length, "the retry issued at least one request").toBeGreaterThan(0);
    expect(after[0].kind, "the retry's FIRST request must be the commit").toBe("commit");
    expect(
      after.filter((p) => p.kind === "read").length,
      "the retry must not re-read the source",
    ).toBe(0);
    const retryCommit = after[0];
    expect(idempotencyKeyOf(retryCommit.body)).toBe(idempotencyKeyOf(firstCommit!.body));
    expect(idempotencyKeyOf(retryCommit.body)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(retryCommit.body).toBe(firstCommit!.body);
  });
  await test.step("the replay added nothing and named the same areas", async () => {
    expect(await getSessionBlockCount(todaySessionId)).toBe(2);
    expect(await getCopyOperationCount(todaySessionId)).toBe(1);
    const blocks = await getSessionBlocksWithFacts(todaySessionId);
    expect(blocks.map((b) => b.primary_area)).toEqual(["Chin", "Upper lip"]);
    await expect(page.getByTestId(`area-section-${blocks[0].id}`)).toHaveAttribute(
      "data-editing",
      "true",
    );
    await expect(page.getByText(NOTHING_TO_COPY_TEXT)).toHaveCount(0);
    for (const b of blocks) {
      expect(b.minutes_performed).toBeNull();
      expect(b.hairs_treated).toBeNull();
    }
  });
});
test("the retained Preview route still reviews and commits, and also lands in the editor @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio(undefined, { chartingView: "current" });
  const { clientId, todaySessionId } = await seedE2eRepeatClientTwoAreas(seed);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/sessions/${todaySessionId}`);
  const tap = makeCounter();
  await tap.click(page.getByTestId("copy-previous-preview"));
  await expect(page.getByTestId("copy-previous-preview-panel")).toBeVisible({ timeout: T });
  expect(await getSessionBlockCount(todaySessionId)).toBe(0);
  await expect(page.getByTestId(/^copy-draft-[0-9a-f-]+$/)).toHaveCount(2);
  await tap.click(page.getByTestId(/^copy-draft-remove-/).first());
  await expect(page.getByTestId(/^copy-draft-[0-9a-f-]+$/)).toHaveCount(1);
  await tap.click(page.getByTestId("copy-previous-commit"));
  await expect.poll(() => getSessionBlockCount(todaySessionId), { timeout: T }).toBe(1);
  await expect(page.locator('[data-testid^="area-section-"][data-editing="true"]')).toHaveCount(1, { timeout: T });
  await expect(page.getByTestId("save-treatment-area")).toHaveCount(1, { timeout: T });
  await expect(page.getByTestId("save-treatment-area")).toBeVisible({ timeout: T });
  await expect(page.getByLabel("Minutes performed (optional)")).toHaveValue("");
  expect(tap.count, "the cautious route costs more taps than the fast path").toBe(3);
});
