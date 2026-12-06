import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  insertBareStudio,
  insertPendingInvite,
  seedOperatorAuthUser,
  seedWelcomeEmailInProgress,
  getWelcomeEmailStateByStudio,
  countStudiosByOwnerEmail,
  countPendingInvitesForStudio,
} from "./helpers/seed";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";

test.describe("welcome-email admin resend — fake Resend", () => {
  test.skip(
    process.env.HONE_E2E_FAKE_RESEND !== "1",
    "requires HONE_E2E_FAKE_RESEND=1",
  );

  async function loginOperator(page: Page): Promise<void> {
    const { email } = await seedOperatorAuthUser();
    await page.goto("/login");
    await page.getByLabel("I am using my invited email address").check();
    await page.locator("#login-email").fill(email);
    const seen = await listMessageIds(email);
    await page.getByRole("button", { name: /send magic link/i }).click();
    const link = await waitForMagicLink(email, E2E_APP_ORIGIN, {
      excludeIds: seen,
    });
    await page.goto(link);
  }

  function resendButton(page: Page) {
    return page.getByRole("button", { name: /resend welcome email/i });
  }
  function statusMessage(page: Page) {
    return page.getByTestId("welcome-resend-status");
  }

  test("success → sent (operator sees 'Welcome email sent.')", async ({
    page,
  }) => {
    const studio = await insertBareStudio("welcome-ok");
    await loginOperator(page);
    await page.goto(`/admin/studios/${studio.studioId}`);

    await resendButton(page).click();
    await expect(statusMessage(page)).toHaveText(/Welcome email sent\./);

    await expect
      .poll(async () => (await getWelcomeEmailStateByStudio(studio.studioId))?.status)
      .toBe("sent");
    const state = await getWelcomeEmailStateByStudio(studio.studioId);
    expect(state?.lastSentAt).not.toBeNull();
    await expect(page.getByText(/delivered/i)).toHaveCount(0);
  });

  test("provider rejection → failed (truthful operator message)", async ({
    page,
  }) => {
    const runId = randomUUID().slice(0, 8);
    const studio = await insertBareStudio(
      "welcome-reject",
      `reject+${runId}@harness.local`,
    );
    await loginOperator(page);
    await page.goto(`/admin/studios/${studio.studioId}`);

    await resendButton(page).click();
    await expect(statusMessage(page)).toHaveText(
      /Send failed\. Please try again\./,
    );
    await expect
      .poll(async () => (await getWelcomeEmailStateByStudio(studio.studioId))?.status)
      .toBe("failed");
  });

  test("provider exception → failed", async ({ page }) => {
    const runId = randomUUID().slice(0, 8);
    const studio = await insertBareStudio(
      "welcome-throw",
      `throw+${runId}@harness.local`,
    );
    await loginOperator(page);
    await page.goto(`/admin/studios/${studio.studioId}`);

    await resendButton(page).click();
    await expect(statusMessage(page)).toHaveText(
      /Send failed\. Please try again\./,
    );
    await expect
      .poll(async () => (await getWelcomeEmailStateByStudio(studio.studioId))?.status)
      .toBe("failed");
  });

  test("retry after a failed attempt succeeds", async ({ page }) => {
    const runId = randomUUID().slice(0, 8);
    const studio = await insertBareStudio(
      "welcome-retry",
      `failonce+${runId}@harness.local`,
    );
    await loginOperator(page);
    await page.goto(`/admin/studios/${studio.studioId}`);

    await resendButton(page).click();
    await expect(statusMessage(page)).toHaveText(
      /Send failed\. Please try again\./,
    );
    await expect
      .poll(async () => (await getWelcomeEmailStateByStudio(studio.studioId))?.status)
      .toBe("failed");

    await expect(resendButton(page)).toBeEnabled();
    await resendButton(page).click();
    await expect(statusMessage(page)).toHaveText(/Welcome email sent\./);
    await expect
      .poll(async () => (await getWelcomeEmailStateByStudio(studio.studioId))?.status)
      .toBe("sent");
  });

  test("a second caller during a live attempt sees in-progress, not sent", async ({
    page,
  }) => {
    const studio = await insertBareStudio("welcome-inflight");
    const liveAttempt = await seedWelcomeEmailInProgress(studio.studioId);
    await loginOperator(page);
    await page.goto(`/admin/studios/${studio.studioId}`);

    await resendButton(page).click();
    await expect(statusMessage(page)).toHaveText(
      /A send is already in progress, nothing sent this time\./,
    );

    const state = await getWelcomeEmailStateByStudio(studio.studioId);
    expect(state?.status).toBe("sending");
    expect(state?.attemptId).toBe(liveAttempt);
    expect(state?.lastSentAt).toBeNull();
  });

  test("resending never duplicates the studio/invitation, never shows delivered or raw text", async ({
    page,
  }) => {
    const studio = await insertBareStudio("welcome-nodup");
    await insertPendingInvite(studio.studioId, studio.ownerEmail, "owner");
    const studiosBefore = await countStudiosByOwnerEmail(studio.ownerEmail);
    const invitesBefore = await countPendingInvitesForStudio(studio.studioId);

    await loginOperator(page);
    await page.goto(`/admin/studios/${studio.studioId}`);

    await resendButton(page).click();
    await expect(statusMessage(page)).toHaveText(/Welcome email sent\./);
    await expect(resendButton(page)).toBeEnabled();
    await resendButton(page).click();
    await expect(statusMessage(page)).toHaveText(/Welcome email sent\./);

    expect(await countStudiosByOwnerEmail(studio.ownerEmail)).toBe(studiosBefore);
    expect(await countPendingInvitesForStudio(studio.studioId)).toBe(
      invitesBefore,
    );

    const msg = (await statusMessage(page).textContent()) ?? "";
    expect(msg).toMatch(/Welcome email sent\./);
    expect(msg.toLowerCase()).not.toContain("delivered");
    expect(msg).not.toContain(studio.ownerEmail);
    expect(msg.toLowerCase()).not.toContain("rejected");
    expect(msg.toLowerCase()).not.toContain("exception");
    expect(msg.toLowerCase()).not.toContain("fake resend");
    await expect(page.getByText(/delivered/i)).toHaveCount(0);
  });
});
