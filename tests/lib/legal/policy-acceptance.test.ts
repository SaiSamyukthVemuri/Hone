import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { CURRENT_POLICY_HEADERS, databaseSavesCurrentPolicy, POLICY_ACCEPTED, policyConsentGiven, PRIVACY_VERSION_HEADER } from "@/lib/legal/policy-acceptance";
import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { namingPolicy } from "@/tests/lib/subscriptions/helpers/saved-policy";

const nothing = async () => ({ data: null, error: null });
beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => undefined));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("the Privacy Policy has a later day than the Terms, so a saved day tells the two texts apart", () => {
  expect(PRIVACY_PUBLISHED_ON > POLICY_PUBLISHED_ON).toBe(true);
  expect(PRIVACY_PUBLISHED_ON.startsWith("draft-")).toBe(POLICY_PUBLISHED_ON.startsWith("draft-"));
});

it("only a page that names both days agrees to the current texts", () => {
  expect(policyConsentGiven(POLICY_ACCEPTED)).toBe(true);
  for (const value of [null, "", "on", "true", POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON, `${PRIVACY_PUBLISHED_ON}.${POLICY_PUBLISHED_ON}`]) expect(policyConsentGiven(value)).toBe(false);
});

describe("asking the database first", () => {
  it.each([
    ["both days", { terms: POLICY_PUBLISHED_ON, privacy: PRIVACY_PUBLISHED_ON }, true],
    ["the Terms day for both, as before 0664", { terms: POLICY_PUBLISHED_ON, privacy: POLICY_PUBLISHED_ON }, false],
    ["other Terms", { terms: "2026-05-22", privacy: PRIVACY_PUBLISHED_ON }, false],
  ])("%s: %s", async (_name, days, current) => {
    expect(await databaseSavesCurrentPolicy({ rpc: namingPolicy(nothing, () => days) })).toBe(current);
  });

  it("no answer is a refusal", async () => {
    expect(await databaseSavesCurrentPolicy({ rpc: async () => ({ data: null, error: { message: "down" } }) })).toBe(false);
  });

  it("is asked with the very header the save carries", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:9");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test");
    const sent: [string, string | null][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const name = String(url).split("/").pop()!;
      sent.push([name, new Headers(init.headers).get(PRIVACY_VERSION_HEADER)]);
      return new Response(JSON.stringify(name === "current_privacy_version" ? PRIVACY_PUBLISHED_ON : POLICY_PUBLISHED_ON), { headers: { "content-type": "application/json" } });
    });
    const db = createAdminClient(CURRENT_POLICY_HEADERS);
    expect(await databaseSavesCurrentPolicy(db)).toBe(true);
    await db.rpc("admin_accept_pending_invitation", { p_user_id: "u" });
    await createAdminClient().rpc("current_privacy_version");
    expect(sent).toEqual([
      ["current_terms_version", PRIVACY_PUBLISHED_ON], ["current_privacy_version", PRIVACY_PUBLISHED_ON],
      ["admin_accept_pending_invitation", PRIVACY_PUBLISHED_ON], ["current_privacy_version", null],
    ]);
  });
});

describe("every place that saves an acceptance", () => {
  const files = ["app", "lib", "components"].flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name)).map((name) => folder + "/" + name));
  const source = (file: string) => readFileSync(file, "utf8");
  const SAVES = /"(claim_hone_signup|claim_hone_another_studio|claim_hone_studio_plan|claim_hone_restart|admin_accept_pending_invitation|accept_studio_offer)"/;
  const saving = files.filter((file) => SAVES.test(source(file)));

  it("is known", () => {
    expect(saving.sort()).toEqual(["app/(app)/settings/subscription/actions.ts", "app/(auth)/accept-invitation/actions.ts", "app/(auth)/no-access/checkout-action.ts"]);
  });

  it.each(saving)("%s asks first, and sends only Hone's own constant", (file) => {
    expect(source(file)).toContain("await databaseSavesCurrentPolicy(admin)");
    expect(source(file)).toContain("createAdminClient(CURRENT_POLICY_HEADERS)");
  });

  it("no file reads the header from a request or writes it by hand", () => {
    expect(files.filter((file) => source(file).includes(PRIVACY_VERSION_HEADER) || source(file).includes("PRIVACY_VERSION_HEADER"))).toEqual(["lib/legal/policy-acceptance.ts"]);
  });
});
