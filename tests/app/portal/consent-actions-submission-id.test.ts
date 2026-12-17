import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ACTION = readFileSync(join(process.cwd(), "app/portal/consent-actions.ts"), "utf8");

describe("D-1: the portal action forwards the form's submission id to the signing core", () => {
  it("reads submission_id from the form and passes it as interaction.submissionId", () => {
    expect(ACTION).toMatch(/formData\.get\("submission_id"\)/);
    expect(ACTION).toMatch(/interaction: \{[\s\S]{0,600}submissionId[,:]/);
  });
});
