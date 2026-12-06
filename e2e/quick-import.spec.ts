import { test, expect, type Page } from "@playwright/test";
import {
  createLocalAuthUser,
  insertMembershipInStudio,
  seedE2eStudio,
  seedNoStudioAuthUser,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";

const IMPORT = "/settings/import";

async function loginNoStudio(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  const link = await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen });
  await page.goto(link);
}

test.describe("Quick Import access control", () => {
  test("anonymous users hitting the import route are redirected to /login", async ({
    page,
  }) => {
    await page.goto(IMPORT);
    await page.waitForURL(/\/login/, { timeout: 20_000 });
  });

  test("a signed-in no-studio user is gated to /no-access", async ({ page }) => {
    const { email } = await seedNoStudioAuthUser();
    await loginNoStudio(page, email);
    await page.goto(IMPORT);
    await page.waitForURL(/\/no-access/, { timeout: 20_000 });
  });
});

test.describe("an ordinary studio owner gets an informational surface only", () => {
  test("the page is truthful and exposes no executable import control", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto(IMPORT);
    await expect(
      page.getByRole("heading", { name: "Import clients and history", level: 2 }),
    ).toBeVisible({ timeout: 20_000 });

    await expect(
      page.getByRole("heading", { name: /Import is currently operator-assisted/i }),
    ).toBeVisible();

    const support = page.getByRole("link", { name: "Contact support" });
    await expect(support).toBeVisible();
    await expect(support).toHaveAttribute("href", /^mailto:support@hone\.care/);

    await expect(page.locator("#import-text")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: /source/i })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /copy template/i }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /import/i })).toHaveCount(0);
    await expect(page.locator("main button[disabled]")).toHaveCount(0);

    await expect(page.getByText("What to have ready")).toBeVisible();
    await expect(page.getByText(/client_name/)).toBeVisible();

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("the settings tab still leads here, so migration help stays findable", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/settings/data");
    await page.getByRole("link", { name: "How importing works" }).click();
    await page.waitForURL(/\/settings\/import/, { timeout: 20_000 });
    await expect(
      page.getByRole("heading", { name: "Import clients and history", level: 2 }),
    ).toBeVisible();
  });
});

const OPERATOR_EMAIL = "e2e@harness.local";

async function seedOperatorOwnedStudio(): Promise<E2eSeed> {
  const seed = await seedE2eStudio();

  const existing = await sql<{ id: string }>(
    `select id::text as id from auth.users where lower(email) = lower($1)`,
    [OPERATOR_EMAIL],
  );
  const userId = existing[0]?.id ?? (await createLocalAuthUser(OPERATOR_EMAIL));

  await sql(
    `update public.practitioners set active = false
      where lower(email) = lower($1)`,
    [OPERATOR_EMAIL],
  );
  await insertMembershipInStudio(seed.studioId, userId, OPERATOR_EMAIL);
  await sql(
    `insert into public.pending_invitations
       (studio_id, email, role, display_name, status, accepted_at)
     values ($1, $2, 'owner', 'E2E Operator', 'accepted', now())`,
    [seed.studioId, OPERATOR_EMAIL],
  );
  return seed;
}

test.describe("a platform operator who owns the studio gets the real island", () => {
  test("the import UI renders and a preview runs — with zero writes", async ({
    page,
  }) => {
    const seed = await seedOperatorOwnedStudio();
    await loginByMagicLink(page, OPERATOR_EMAIL);

    await page.goto(IMPORT);
    await expect(
      page.getByRole("heading", { name: "Import clients and history", level: 2 }),
    ).toBeVisible({ timeout: 20_000 });

    await expect(page.getByText(/Operator-assisted import\./).first()).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /Import is currently operator-assisted/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Contact support" }),
    ).toHaveCount(0);

    await expect(page.locator("#import-text")).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: /copy template/i }),
    ).toBeVisible();

    const tsv = [
      "client_name\temail\ttreatment_area\tlast_visit_date",
      `Maya Operator ${seed.runId}\tmaya-op-${seed.runId}@example.com\tUpper lip\t2024-11-02`,
      `Maya Operator ${seed.runId}\tmaya-op-${seed.runId}@example.com\tChin\t2024-11-15`,
      `Jordan Operator ${seed.runId}\tjordan-op-${seed.runId}@example.com\tNeck\t2024-10-01`,
    ].join("\n");
    await page.locator("#import-text").fill(tsv);
    await page.getByRole("button", { name: /preview import/i }).click();

    const groupRows = page
      .locator("li")
      .filter({ hasText: `Operator ${seed.runId}` });
    await expect(groupRows).toHaveCount(2, { timeout: 20_000 });
    await expect(
      page.getByText(`Maya Operator ${seed.runId}`).first(),
    ).toBeVisible();
    await expect(
      page.getByText(`Jordan Operator ${seed.runId}`).first(),
    ).toBeVisible();
    await expect(page.getByText(/Upper lip/).first()).toBeVisible();

    await expect(
      page.getByRole("button", { name: /confirm import/i }),
    ).toBeVisible();

    const [batches] = await sql<{ n: number }>(
      `select count(*)::int as n from public.import_batches where studio_id = $1`,
      [seed.studioId],
    );
    const [memories] = await sql<{ n: number }>(
      `select count(*)::int as n from public.imported_treatment_memories
        where studio_id = $1`,
      [seed.studioId],
    );
    const [clients] = await sql<{ n: number }>(
      `select count(*)::int as n from public.clients where studio_id = $1`,
      [seed.studioId],
    );
    expect(batches.n).toBe(0);
    expect(memories.n).toBe(0);
    expect(clients.n).toBe(0);
  });
});
