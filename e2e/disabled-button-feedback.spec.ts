import { expect, test, type Locator, type Page } from "@playwright/test";
import { seedE2eStudio, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
// Two frames let the input's :hover/:active start its transition; then every finite transition on the element or an ancestor (colour is inherited) is waited out.
const settled = (l: Locator) =>
  l.evaluate(async (el) => {
    const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
    void getComputedStyle(el).backgroundColor;
    await frame();
    await frame();
    for (let round = 0; round < 20; round++) {
      const moving = document.getAnimations().filter((a) => {
        const effect = a.effect as KeyframeEffect | null;
        if (!effect?.target?.contains(el) || a.playState !== "running") return false;
        return effect.getComputedTiming().endTime !== Infinity;
      });
      if (moving.length === 0) return;
      await Promise.all(moving.map((a) => a.finished.catch(() => undefined)));
    }
    throw new Error("still animating after 20 rounds");
  });
const look = (l: Locator) =>
  l.evaluate((e) => {
    const c = getComputedStyle(e);
    return [c.backgroundColor, c.color, c.borderTopColor, c.boxShadow, c.transform, c.opacity].join("|");
  });
async function states(page: Page, b: Locator) {
  await page.mouse.move(1, 1);
  await settled(b);
  const rest = await look(b);
  await b.hover({ force: true });
  await settled(b);
  const hover = await look(b);
  await page.mouse.down();
  await settled(b);
  const pressed = await look(b);
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await page.mouse.move(1, 1);
  return { rest, hover, pressed };
}
test("a disabled Button shows no hover or pressed change; once enabled it does", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const seed = await seedE2eStudio();
  const [j] = await sql<{ out_result: string }>(`select * from public.set_studio_payment_jurisdiction($1,'CA','cad',$2,$3,false,$4)`, [seed.studioId, "fixture:disabled-button", "Synthetic verified payment currency", `fixture:${seed.runId}`]);
  expect(j?.out_result).toBe("initialized");
  await sql(`update public.studios set cancellation_policy_text=$2, no_show_policy_text='' where id=$1`, [seed.studioId, "Less than 48 hours: 50%. Same-day cancellations: 100%."]);
  const snapshot = async () => (await sql<{ j: string }>(`select to_jsonb(s)::text as j from public.studios s where id = $1`, [seed.studioId]))[0]!.j;
  const before = await snapshot();
  await loginAsOwner(page, seed);
  await page.goto("/settings/payments/fees");
  const card = page.getByRole("region", { name: "Late cancellation fee", exact: true });
  const save = card.getByRole("button", { name: "Save rules", exact: true });
  await expect(save).toBeDisabled();
  const off = await states(page, save);
  expect(off.hover, "a disabled button's hover look equals its rest look").toBe(off.rest);
  expect(off.pressed, "a disabled button's pressed look equals its rest look").toBe(off.rest);
  expect(await save.evaluate((e) => getComputedStyle(e).cursor), "the pointer says not allowed").toBe("not-allowed");
  await card.getByRole("spinbutton", { name: "Notice window" }).fill("48");
  await card.locator("#notice-rate-value").fill("50");
  await card.locator("#same-rate-value").fill("100");
  await card.getByText("Review your cancellation policy", { exact: true }).click();
  await card.getByRole("checkbox").check();
  await expect(save).toBeEnabled();
  const on = await states(page, save);
  expect(on.hover, "an enabled button's hover differs from rest").not.toBe(on.rest);
  expect(on.pressed, "an enabled button's pressed look differs from rest").not.toBe(on.rest);
  expect(on.pressed, "and from hover").not.toBe(on.hover);
  expect(await snapshot(), "nothing was saved: the studio row is identical").toBe(before);
});
