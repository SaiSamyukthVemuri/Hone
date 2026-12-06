import { describe, expect, it } from "vitest";
import { toPerformerOptions } from "@/lib/sessions/performer-options";
import type { Practitioner } from "@/lib/types/database";
const FULL_PRACTITIONER: Practitioner = {
  id: "p1", studio_id: "SENTINEL-studio", user_id: "SENTINEL-user",
  display_name: "Visible Name", email: "visible@example.test", role: "owner",
  active: true, color: "SENTINEL-color",
  terms_accepted_at: "SENTINEL-terms-at", terms_version: "SENTINEL-terms-v",
  privacy_accepted_at: "SENTINEL-privacy-at", privacy_version: "SENTINEL-privacy-v",
  calendar_feed_token_hash: "SENTINEL-feed-hash",
  default_machine_frequency: null, created_at: "SENTINEL-created",
} as Practitioner;
describe("DAT-001 SessionPerformerLine receives only what it renders", () => {
  it("projects a practitioner to exactly id, display_name and email", () => {
    expect(toPerformerOptions([FULL_PRACTITIONER])).toEqual([
      { id: "p1", display_name: "Visible Name", email: "visible@example.test" },
    ]);
    expect(JSON.stringify(toPerformerOptions([FULL_PRACTITIONER]))).not.toContain("SENTINEL");
  });
});
