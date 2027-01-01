import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const STATUS_LIB = "lib/sms/sender-status.ts";
const CARD = "app/(app)/settings/integrations/text-messaging/TextingSettingsCard.tsx";
const VIEW = "lib/sms/texting-setup-view.ts";
const OVERVIEW_READER = "lib/sms/texting-overview-read.ts";
const PAGE = "app/(app)/settings/integrations/text-messaging/page.tsx";
const codeOnly = (source: string) =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
const SURFACES = [
  { name: "sender-status lib", rel: STATUS_LIB },
  { name: "settings card", rel: CARD },
  { name: "setup view", rel: VIEW },
  { name: "overview reader", rel: OVERVIEW_READER },
] as const;
describe("the comment stripper itself", () => {
  it("keeps code and drops prose", () => {
    const raw = read(STATUS_LIB);
    const code = codeOnly(raw);
    expect(code).toContain("export function senderApproval");
  });
});
describe("no provider, no orchestration, no claim", () => {
  const FORBIDDEN = [
    "provisionStudioSmsSender",
    "adoptExistingStudioSmsSender",
    "searchAvailableSenderNumbers",
    "createProvisioningStore",
    "resolveProvisioningProvider",
    "liveProvisioningArmed",
    "twilioProvisioningProvider",
    "FakeSmsProvisioningProvider",
    "fenceProviderMutations",
    "sendProvisioningTest",
    "renewLease",
  ] as const;
  for (const { name, rel } of [...SURFACES, { name: "setup status page", rel: PAGE }]) {
    const code = codeOnly(read(rel));
    for (const symbol of FORBIDDEN) {
      it(`${name} never references ${symbol}`, () => {
        expect(code).not.toContain(symbol);
      });
    }
  }
});
describe("no write reaches studio_sms_senders from this surface", () => {
  for (const { name, rel } of SURFACES) {
    const code = codeOnly(read(rel));
    it(`${name} performs no insert/update/upsert/delete`, () => {
      expect(code).not.toMatch(/\.insert\(/);
      expect(code).not.toMatch(/\.update\(/);
      expect(code).not.toMatch(/\.upsert\(/);
      expect(code).not.toMatch(/\.delete\(/);
    });
    it(`${name} calls no RPC`, () => {
      expect(code).not.toMatch(/\.rpc\(/);
    });
  }
});
describe("authority is the database's, not this module's", () => {
  const code = codeOnly(read(STATUS_LIB));
  it("never constructs a service-role client", () => {
    expect(code).not.toContain("createAdminClient");
    expect(code).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(code).not.toContain("service_role");
  });
  it("the page passes the request-scoped session client", () => {
    const page = codeOnly(read(PAGE));
    expect(page).toContain("readOwnStudioSmsSender");
    expect(page).toMatch(/const session = await createClient\(\);\s*const smsRead = await readOwnStudioSmsSender\(session, studio\.id\);/);
    expect(page.match(/readOwnStudioSmsSender\(/g)).toHaveLength(1);
    expect(page).toContain("readTextingFacts({ session, admin, studio })");
    expect(page.match(/createAdminClient\(/g) ?? []).toHaveLength(1);
    expect(page).toMatch(/const admin = createAdminClient\(\)/);
    expect(page).toMatch(/readOwnSenderRecovery\(admin, smsRead, studio\.id, practitioner\.user_id\)/);
    expect(page).toMatch(/const us = ownNumberPath\(facts\.country\) !== null\s+\? await readUsTextingEntitlement\(admin, studio\.id, entitlementStage\(facts\), practitioner\.user_id\) : null;/);
    const funding = codeOnly(read("lib/sms/us-sms-pilot.ts"));
    expect(page).toContain('const pilot = facts.country === "US" ? await readUsSmsPilot(admin, studio.id, practitioner.user_id) : "unavailable";');
    expect(page).toContain('const receipt = typeof pilot === "object" ? pilot.receipt : null;');
    expect(page).toContain('const limited = us === "sponsored" && receipt?.state === "accepted" ? receipt : null;');
    expect(page).toContain("const ordinary = ordinaryUsTextFunding(us, pilot);");
    expect(funding).toContain('if (access !== "paid" && access !== "sponsored") return false;');
    expect(funding).toContain('if (typeof pilot === "string") return pilot === "unavailable";');
    expect(funding).toContain("US_SMS_PILOT.kinds.every(([key]) => choices[key] === false)");
    expect(page).toContain("const funded = ordinary || limited !== null;");
    expect(page).toContain('const texts = ordinary || pilot === "unavailable" ? openTexts?.choice ?? null : null;');
    expect(page).toContain('const mayFile = us === "legacy" ? numberInScope(studio.id) : funded;');
    expect(page).toContain("carrierFormOpen: mayFile && tollFreeFormOpen()");
    expect(page).toContain('view.kind === "setup" && view.step === 3 && mayFile && businessFormOpen() ? await createCustomerProfileStore(admin).read(studio.id)');
    expect(page.indexOf("createAdminClient()")).toBeGreaterThan(page.indexOf('practitioner.role !== "owner"'));
    expect(page).not.toMatch(/createAdminClient\(\)\s*\.(from|rpc)\(/);
  });
  it("stays read-only and refuses a missing or stale decision before showing an enrollment or carrier form", () => {
    const page = codeOnly(read(PAGE));
    const owner = 'practitioner.role !== "owner" || !practitioner.active || !practitioner.user_id || practitioner.studio_id !== studio.id';
    expect(page).toContain(owner);
    expect(page.indexOf(owner)).toBeLessThan(page.indexOf("await createClient()"));
    expect(page.indexOf("readTextingFacts({ session, admin, studio })")).toBeLessThan(page.indexOf("await readUsTextingEntitlement("));
    expect(page).toContain('const sharedRoute = facts.country === "CA" && !studioMaySendSms(studio.id);');
    expect(page).toContain("const policy = sharedRoute ? await readCanadianEnrollment(admin, studio.id) : null;");
    expect(page).toContain('const offer = policy?.state === "off" ? canadianOffer(studio, practitioner.user_id, policy) : null;');
    expect(page).toContain('view.kind === "turn_on" && !offer');
    expect(page).toContain('if (!startedSender(facts)) return "setup";');
    expect(page).toContain('if (facts.approval === "needs_changes" || facts.approval === "rejected") return "correction";');
    expect(page).toContain('if (facts.approval === "not_filed") return "filing";');
    expect(page).toContain('if (facts.approval === "approved") return "launch";');
    expect(page).toContain('if (us === "unreadable" || us === "billing_review") return { kind: "stopped", reason: "unreadable", phone: null };');
    expect(page).not.toMatch(/\.(insert|update|upsert|delete)\(|enrollCanadianTexting|turnOnSharedTexting|searchSenderNumbersAction|accountForSetup/);
    expect([...page.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1])).toEqual(["studio_texting_reminders_state"]);
  });
  it("the overview reader builds no client, and reads the owner's row through the session client", () => {
    const reader = codeOnly(read(OVERVIEW_READER));
    expect(reader).toContain('import "server-only"');
    expect(reader).not.toMatch(/createAdminClient|createClient|SUPABASE_SERVICE_ROLE_KEY/);
    expect(reader).not.toMatch(/\.from\(/);
    expect(reader).toContain("await readOwnSenderReading(admin, studio.id, held)");
    expect(reader.match(/readOwnStudioSmsSender\([^)]*\)/g)).toEqual(["readOwnStudioSmsSender(session, studio.id)"]);
  });
  it("the approval reader only READS: 0423's verdict and 0229's registration state, nothing else", () => {
    const reader = codeOnly(read("lib/sms/sender-approval-read.ts"));
    expect(reader).not.toContain("createAdminClient");
    expect(reader).not.toMatch(/\.(insert|update|upsert|delete|from)\(/);
    expect([...reader.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1])).toEqual(["get_live_studio_sms_sender_registration_state"]);
    expect(reader).toContain("resolveStudioSmsSender(admin, studioId)");
  });
  it("the page stays owner-only", () => {
    const page = codeOnly(read(PAGE));
    expect(page).toMatch(/practitioner\.role !== "owner"/);
    expect(page).toMatch(/<OwnerOnlyNotice>/);
    expect(page).not.toMatch(/redirect\(/);
  });
  it("the recovery reader uses only the existing studio-scoped definer reads", () => {
    const reader = codeOnly(read("lib/sms/sender-setup-recovery.ts"));
    expect(reader).toContain('import "server-only"');
    expect(reader).not.toContain("createAdminClient");
    expect(reader).not.toMatch(/\.(insert|update|upsert|delete|from)\(/);
    expect([...reader.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1])).toEqual([
      "get_live_studio_sms_sender_registration_state",
      "get_releasable_studio_sms_claim",
    ]);
    expect(codeOnly(read(PAGE))).toContain("resume: resumable ? recovery.attempt : null,");
  });
});
describe("the settings card saves only through the two owner-checked settings actions", () => {
  it("imports no other action, and no client of its own", () => {
    const code = codeOnly(read(CARD));
    expect([...code.matchAll(/from "([^"]*actions)"/g)].map((m) => m[1])).toEqual(["../../studio/sms-settings-actions", "../../waitlist/texts-actions"]);
    expect(code).not.toMatch(/createAdminClient|createClient|fetch\(/);
  });
});
describe("the number picker: owner-only, one provider gate, no send of its own", () => {
  const ACTIONS = "app/(app)/settings/integrations/text-messaging/actions.ts";
  const FORMS = ["SetupFlow", "NumberStep", "TollFreeVerification"].map((name) => `app/(app)/settings/integrations/text-messaging/${name}.tsx`);
  const PICKER = "lib/sms/sender-picker.ts";
  it("the actions check the owner role before anything else and choose the provider only through pickerProviderKind", () => {
    const code = codeOnly(read(ACTIONS));
    expect(code).toMatch(/^"use server";/m);
    expect(code).toMatch(/practitioner\.role !== "owner"/);
    expect(code).toContain("pickerProviderKind(process.env)");
    expect(code).not.toContain("resolveProvisioningProvider");
    expect(code).not.toContain("liveProvisioningArmed");
    expect(code).not.toContain("provisionStudioSmsSender");
    expect(code).not.toContain("adoptExistingStudioSmsSender");
  });
  it("the client forms hold no provider, no service-role client and no orchestration", () => {
    const code = FORMS.map((form) => codeOnly(read(form))).join("\n");
    for (const symbol of ["createAdminClient", "createProvisioningStore", "twilioProvisioningProvider", "fakeSmsProvisioningProvider", "provisionStudioSmsSender", "adoptExistingStudioSmsSender", "@/lib/sms/sender-picker\""]) {
      expect(code).not.toContain(symbol);
    }
  });
  it("the picker sends nothing itself: its only test text is the provisioning test inside provision/adopt", () => {
    const code = codeOnly(read(PICKER));
    expect(code).not.toContain("sendSmsSafely");
    expect(code).not.toContain("sendProvisioningTest");
    expect(code).not.toMatch(/\.rpc\(/);
  });
});
