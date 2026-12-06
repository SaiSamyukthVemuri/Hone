import { test, expect, type Page } from "@playwright/test";

import { seedE2eStudio, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 20_000;

async function seedNotifications(page: Page) {
  const seed = await seedE2eStudio();
  await sql(
    `insert into public.practitioner_notifications
       (studio_id, event_type, title, body, href, read_at)
     values ($1, 'appointment_booked', $2, 'Seeded unread body',   '/notifications', null),
            ($1, 'appointment_booked', $3, 'Seeded read body',     '/notifications', now()),
            ($1, 'appointment_booked', $4, 'Seeded unlinked body', null,             null)`,
    [
      seed.studioId,
      `UNREAD ${seed.runId}`,
      `ALREADYREAD ${seed.runId}`,
      `UNLINKED ${seed.runId}`,
    ],
  );
  await loginAsOwner(page, seed);
  await page.goto("/notifications");
  return seed;
}

test.describe("UI-02 status has a text equivalent", () => {
  test("an unread row carries 'Unread' in its accessible name; a read row does NOT", async ({
    page,
  }) => {
    const seed = await seedNotifications(page);

    const unread = page.getByText(`UNREAD ${seed.runId}`).first();
    await expect(unread).toBeVisible({ timeout: T });

    const linked = await page.locator("li a").count();
    expect(linked, "fixture: two seeded rows must render as links").toBe(2);

    const unreadByName = page.getByRole("link", { name: /Unread\./ });
    expect(await unreadByName.count()).toBe(1);

    const named = await page.locator("li").evaluateAll((els) =>
      els
        .map((el) => el.textContent ?? "")
        .filter((t) => t.includes("Unread.")).length,
    );
    expect(named, "only the two unread rows carry the word").toBe(2);

    const readHasWord = await page
      .getByText(`ALREADYREAD ${seed.runId}`)
      .first()
      .evaluate((el) => (el.closest("li")?.textContent ?? "").includes("Unread."));
    expect(readHasWord, "a READ row must never announce Unread").toBe(false);

    const unlinkedHasWord = await page
      .getByText(`UNLINKED ${seed.runId}`)
      .first()
      .evaluate((el) => (el.closest("li")?.textContent ?? "").includes("Unread."));
    expect(unlinkedHasWord, "an unlinked unread row still announces state").toBe(true);

    const srBox = await page
      .locator("li .sr-only")
      .first()
      .evaluate((el) => {
        const e = el as HTMLElement;
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return { w: r.width, h: r.height, pos: cs.position, overflow: cs.overflow };
      });
    expect(srBox.w).toBeLessThanOrEqual(1);
    expect(srBox.h).toBeLessThanOrEqual(1);
    expect(srBox.pos).toBe("absolute");
    expect(srBox.overflow).toBe("hidden");
  });

  test("the status dot stays out of the accessibility tree", async ({ page }) => {
    const seed = await seedNotifications(page);
    await expect(page.getByText(`UNREAD ${seed.runId}`).first()).toBeVisible({ timeout: T });

    const dotExposed = await page.evaluate(() => {
      const dots = Array.from(
        document.querySelectorAll<HTMLElement>("span.rounded-full.bg-rose-600"),
      );
      return dots.filter((d) => d.getAttribute("aria-hidden") === null).length;
    });
    expect(dotExposed).toBe(0);
  });

  test("the sr-only text contributes NO layout — measured by removing it", async ({
    page,
  }) => {
    const seed = await seedNotifications(page);
    const row = page.getByText(`UNREAD ${seed.runId}`).first();
    await expect(row).toBeVisible({ timeout: T });

    const delta = await row.evaluate((el) => {
      const li = el.closest("li") as HTMLElement;
      const list = li.parentElement as HTMLElement;
      const idx = Array.from(list.children).indexOf(li);
      const neighbour = list.children[idx + 1] as HTMLElement | undefined;
      const read = () => ({
        w: li.offsetWidth,
        h: li.offsetHeight,
        top: li.offsetTop,
        nTop: neighbour ? neighbour.offsetTop : -1,
        page: document.body.scrollHeight,
      });
      const before = read();
      const sr = li.querySelector(".sr-only");
      if (!sr) return { found: false, before, after: before };
      sr.remove();
      void li.offsetHeight;
      return { found: true, before, after: read() };
    });

    expect(delta.found, "the sr-only span must be present to measure").toBe(true);
    expect(delta.after).toEqual(delta.before);
  });
});
