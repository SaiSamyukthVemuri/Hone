import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  sanitizeAdminAuditMetadata,
  logAdminAction,
} from "@/lib/audit/admin-actions";
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
describe("sanitizeAdminAuditMetadata — allowlist + redaction", () => {
  it("keeps safe primitive keys/values", () => {
    const out = sanitizeAdminAuditMetadata({
      slug: "willow",
      reason: "studio_insert_failed",
      has_resolution_note: true,
      count: 3,
    });
    expect(out).toEqual({
      slug: "willow",
      reason: "studio_insert_failed",
      has_resolution_note: true,
      count: 3,
    });
  });
  it("drops sensitive-looking KEYS entirely (token/secret/url/card/email/phone/etc.)", () => {
    const out = sanitizeAdminAuditMetadata({
      token: "RAWSECRET",
      raw_token: "x",
      api_key: "k",
      stripe_secret: "sk_live_x",
      password: "p",
      authorization: "Bearer x",
      cookie: "c",
      url: "https://hone.care/portal/verify/TOK",
      magic_link: "https://hone.care/portal/verify/TOK",
      card: "4242424242424242",
      cvc: "123",
      email: "client@example.com",
      phone: "555-1212",
      ssn: "000",
    });
    expect(out).toEqual({});
  });
  it("drops non-primitive values + truncates long strings", () => {
    const out = sanitizeAdminAuditMetadata({
      nested: { a: 1 },
      arr: [1, 2, 3],
      big: "x".repeat(1000),
    });
    expect(out.nested).toBeUndefined();
    expect(out.arr).toBeUndefined();
    expect(typeof out.big).toBe("string");
    expect((out.big as string).length).toBeLessThanOrEqual(200);
  });
  it("never lets a token/url/card/email survive into the JSON", () => {
    const out = sanitizeAdminAuditMetadata({
      token: "sk_live_DEADBEEF",
      url: "https://x/verify/TOK",
      card: "4242424242424242",
      email: "a@b.com",
    });
    const blob = JSON.stringify(out).toLowerCase();
    expect(blob).not.toContain("sk_live");
    expect(blob).not.toContain("verify/tok");
    expect(blob).not.toContain("4242");
    expect(blob).not.toContain("a@b.com");
  });
});
describe("logAdminAction — fail-soft (never throws)", () => {
  it("never throws when the admin client / insert is unavailable, and says that nothing was saved", async () => {
    await expect(
      logAdminAction({
        actorUserId: "u1",
        actorEmail: "op@example.com",
        action: "studio_created",
        targetType: "studio",
        outcome: "succeeded",
        metadata: { slug: "willow" },
      }),
    ).resolves.toBe(false);
  });
});
describe("admin actions are wired to the audit log (source pins)", () => {
  const STUDIO = read("app/admin/studios/new/actions.ts");
  const COMMERCIAL = read("lib/commercial/server.ts");
  const AGREEMENTS = read("supabase/migrations/0599_studio_agreements.sql");
  const OPS = read("app/admin/ops-alerts/issue-actions.ts");
  const ISSUES = read("supabase/migrations/0634_issue_history.sql");
  const DEMO = read("app/admin/actions.ts");
  const HELPER = read("lib/audit/admin-actions.ts");
  const PAGE = read("app/admin/audit/page.tsx");
  it("studio creation: the app logs blocked and failed, the database command logs success with the studio in one transaction, and neither names the owner", () => {
    expect(STUDIO).toMatch(/commercialOperator\("studio_created"/);
    expect(STUDIO).toMatch(/runCommand\(operator, "create_studio_from_draft"[\s\S]*?action: "studio_created"/);
    expect(COMMERCIAL).toMatch(/outcome: "blocked"/);
    expect(COMMERCIAL).toMatch(/outcome: "failed", metadata: \{ reason: "command_failed" \}/);
    const rows = [...AGREEMENTS.matchAll(/perform public\.hone_commercial_audit\([\s\S]*?\);/g)].map((m) => m[0]);
    expect(rows.some((row) => row.includes("'studio_created'"))).toBe(true);
    for (const row of rows) expect(row).not.toMatch(/owner_|email'|phone|notes/);
  });
  it("closing and reopening a group of alerts is logged by the app when blocked or failed and by the database when done, never with the note", () => {
    for (const action of ["issue_resolved", "issue_reopened"]) {
      expect(OPS).toContain(`commercialOperator("${action}"`);
      expect(OPS).toContain(`action: "${action}"`);
    }
    const rows = [...ISSUES.matchAll(/perform public\.hone_commercial_audit\([\s\S]*?\);/g)].map((m) => m[0]);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).not.toMatch(/p_note/);
  });
  it("demo-contacted logs the outcome", () => {
    expect(DEMO).toMatch(/action: "demo_request_contacted"/);
    expect(DEMO).toMatch(/outcome: "succeeded"/);
  });
  it("the helper insert stores no secret columns (only ids/action/outcome/metadata)", () => {
    const start = HELPER.indexOf(".insert({");
    const payload = HELPER.slice(start, HELPER.indexOf("});", start));
    expect(payload).toMatch(/actor_user_id/);
    expect(payload).toMatch(/metadata: sanitizeAdminAuditMetadata/);
    expect(payload).not.toMatch(/token|secret|card|url|password|cookie|authorization/i);
  });
  it("the /admin audit page is isAdmin-gated + reads via the helper + no raw JSON dump", () => {
    expect(PAGE).toMatch(/isAdmin\(user\)/);
    expect(PAGE).toMatch(/getRecentAdminActionEvents\(/);
    expect(PAGE).not.toMatch(/JSON\.stringify\(.*metadata/);
    expect(PAGE).not.toMatch(/stripe|sendEmail|twilio|sendSms/i);
  });
});
