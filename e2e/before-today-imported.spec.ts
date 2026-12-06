import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

test.describe("imported memory in Before Today", () => {
  test("imported history appears in Before Today, labelled not-charted-live", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const runId = randomUUID().slice(0, 8);
    const clientName = `Maya BT ${runId}`;

    const batchId = randomUUID();
    const clientId = randomUUID();
    await sql(
      `insert into public.import_batches
         (id, studio_id, source_type, source_label, row_count, completed_at)
       values ($1, $2, 'paper_card', 'CSV/TSV import', 1, now())`,
      [batchId, seed.studioId],
    );
    await sql(
      `insert into public.clients (id, studio_id, name, email)
       values ($1, $2, $3, $4)`,
      [clientId, seed.studioId, clientName, `maya-bt-${runId}@example.com`],
    );
    await sql(
      `insert into public.imported_treatment_memories
         (studio_id, client_id, import_batch_id, source_type,
          treatment_area_text, occurred_on, probe_lot, tolerance_text,
          reaction_text, caution_note, source_row_number)
       values ($1, $2, $3, 'paper_card', 'Upper lip', '2024-11-02', 'L-204',
               '4/5', 'Mild redness', 'Lower energy next time', 1)`,
      [seed.studioId, clientId, batchId],
    );

    await loginAsOwner(page, seed);

    await page.goto("/clients");
    await expect(page.getByText(clientName).first()).toBeVisible({
      timeout: 20_000,
    });
    await page.goto(`/clients/${clientId}`);

    await expect(page.getByText("Imported treatment memory")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText(/not charted live in Hone/i)).toBeVisible();
    await expect(page.getByText("Imported from paper card")).toBeVisible();
    await expect(page.getByText("Upper lip").first()).toBeVisible();
    await expect(page.getByText("Lot L-204")).toBeVisible();

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
