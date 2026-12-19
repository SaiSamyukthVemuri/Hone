import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { INTAKE_STEPS, NONE_VALUE, type Question } from "@/lib/intake/questions";

const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "ipad-810", width: 810, height: 1080 },
  { name: "mobile-390", width: 390, height: 844 },
] as const;
const SHOTS = process.env.HONE_E2E_SHOT_DIR;

const QUESTIONS = INTAKE_STEPS.flatMap((step) => step.questions);
const stepOf = (key: string) => INTAKE_STEPS.find((s) => s.questions.some((q) => q.key === key))!.id;
const LAST = INTAKE_STEPS.length;

function answer(question: Question): unknown {
  switch (question.type) {
    case "checkbox": return true;
    case "yes_no": return "no";
    case "date": return "1990-01-01";
    case "single_select": return question.options?.[0]?.value;
    case "multi_select": return [question.options?.find((o) => o.value === NONE_VALUE)?.value ?? question.options?.[0]?.value];
    default: return question.key === "email" ? "intake-reveal@harness.local" : "Synthetic answer";
  }
}

const answersWithout = (...missing: string[]) => Object.fromEntries(QUESTIONS
  .filter((q) => q.required && !q.conditional && !missing.includes(q.key))
  .map((q) => [q.key, answer(q)]));

const PREFILLED = new Set(["legal_name", "email", "phone"]);
const ONE_OF_EACH_TYPE = (["short_text", "long_text", "date", "yes_no", "single_select", "multi_select", "checkbox"] as const)
  .map((type) => ({ type, key: QUESTIONS.find((q) => q.type === type && q.required && !q.conditional && !PREFILLED.has(q.key))!.key }));

async function openIntake(page: Page, seed: E2eSeed): Promise<string> {
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'E2E Intake Reveal',$3)`,
    [clientId, seed.studioId, `reveal-${clientId.slice(0, 8)}@harness.local`]);
  const raw = randomBytes(32).toString("base64url");
  await sql(`insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at) values ($1,$2,$3, now() + interval '7 days')`,
    [seed.studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")]);
  await page.context().addCookies([{ name: "hone_portal_session", value: raw, domain: "localhost", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
  await page.goto(`/book/${seed.slug}/visit`);
  const firstTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
  await expect(firstTime).toBeVisible({ timeout: 20_000 });
  await firstTime.click();
  await page.getByRole("button", { name: "Reserve this time" }).click();
  await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
  return clientId;
}

async function parkDraft(page: Page, clientId: string, responses: Record<string, unknown>, step: number) {
  await sql(`update public.client_intake_forms set responses = $2::jsonb, current_step = $3
              where client_id = $1 and status = 'in_progress' and deleted_at is null`, [clientId, JSON.stringify(responses), step]);
  await page.reload();
  await expect(page.getByRole("heading", { name: INTAKE_STEPS[step - 1]!.title })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
}

async function press(page: Page, step: number) {
  await page.getByRole("button", { name: step < LAST ? "Continue" : "Continue to review", exact: true }).click();
}

async function placement(page: Page, key: string) {
  return page.evaluate(async (id) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const question = document.getElementById(id);
    const box = question?.closest("[data-question]") ?? question;
    if (!question || !box) return null;
    let last = -1;
    for (let i = 0; i < 60; i++) {
      await frame();
      const top = box.getBoundingClientRect().top;
      if (Math.abs(top - last) < 0.5) break;
      last = top;
    }
    const r = box.getBoundingClientRect();
    const active = document.activeElement;
    return {
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      viewport: window.innerHeight,
      focusedInside: !!active && question.contains(active),
      invalid: question.getAttribute("aria-invalid"),
    };
  }, key);
}

async function expectRevealed(page: Page, key: string) {
  const at = await placement(page, key);
  expect(at, `#${key} exists`).not.toBeNull();
  expect(at!.invalid, `#${key} is highlighted`).toBe("true");
  expect(at!.focusedInside, `focus is inside #${key}`).toBe(true);
  expect(at!.top, `#${key} top is in the viewport`).toBeGreaterThanOrEqual(0);
  expect(at!.top, `#${key} top is in the viewport`).toBeLessThan(at!.viewport);
  if (at!.bottom - at!.top <= at!.viewport) expect(at!.bottom, `#${key} is fully in view`).toBeLessThanOrEqual(at!.viewport);
  return at!;
}

test.describe("Intake: Continue goes to the exact missing question (HON-142 P2)", () => {
  for (const vp of VIEWPORTS) {
    test(`every question type, hair growth and scarring, then the next page at the top (${vp.name})`, async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio();
      await sql(`update public.studios set booking_steps_v6_enabled = true where id = $1`, [seed.studioId]);
      const clientId = await openIntake(page, seed);
      const evidence: Record<string, unknown> = {};

      for (const { type, key } of ONE_OF_EACH_TYPE) {
        await parkDraft(page, clientId, answersWithout(key), stepOf(key));
        await press(page, stepOf(key));
        evidence[`${type}:${key}`] = await expectRevealed(page, key);
      }

      await parkDraft(page, clientId, answersWithout("hair_growth_duration", "other_methods"), stepOf("hair_growth_duration"));
      await press(page, stepOf("hair_growth_duration"));
      evidence.hair_growth_duration = await expectRevealed(page, "hair_growth_duration");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/p2-hair-growth-${vp.name}.png` });
      await page.locator("#hair_growth_duration").getByRole("button", { name: "1 to 3 years" }).click();
      await press(page, stepOf("hair_growth_duration"));
      evidence.other_methods = await expectRevealed(page, "other_methods");
      await expect(page.locator("#hair_growth_duration").getByRole("button", { name: "1 to 3 years" })).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#had_electrolysis").getByRole("button", { name: "No" })).toHaveAttribute("aria-pressed", "true");
      await page.locator("#other_methods").getByRole("button", { name: "I haven't tried any of these" }).click();

      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await press(page, stepOf("hair_growth_duration"));
      await expect(page.getByRole("heading", { name: INTAKE_STEPS[stepOf("hair_growth_duration")]!.title })).toBeFocused();
      const top = await page.evaluate(() => document.querySelector("[data-intake-top]")!.getBoundingClientRect().top);
      evidence.nextPageTop = Math.round(top);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThan(40);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/p2-next-page-top-${vp.name}.png` });

      await parkDraft(page, clientId, answersWithout("scarring_tendency"), LAST);
      await press(page, LAST);
      await expect(page.getByRole("heading", { name: INTAKE_STEPS[stepOf("scarring_tendency") - 1]!.title })).toBeVisible();
      evidence.scarring_tendency = await expectRevealed(page, "scarring_tendency");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/p2-scarring-${vp.name}.png` });
      await expect(page.getByRole("heading", { name: "Review & sign" })).toHaveCount(0);

      await testInfo.attach("viewport-positions", { body: JSON.stringify(evidence, null, 2), contentType: "application/json" });
    });
  }
});
