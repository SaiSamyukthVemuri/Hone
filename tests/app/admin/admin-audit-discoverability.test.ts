import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const ADMIN_HOME = read("app/admin/page.tsx");
const AUDIT_PAGE = read("app/admin/audit/page.tsx");
const ADMIN_LAYOUT = read("app/admin/layout.tsx");
const APP_LAYOUT = read("app/(app)/layout.tsx");
describe("the admin navigation exposes the audit log", () => {
  it("has an Audit history entry on every admin page", () => {
    expect(ADMIN_LAYOUT).toContain("<AdminShell");
    expect(read("app/admin/admin-shell.tsx")).toContain("<AdminNav");
    expect(read("app/admin/admin-nav.tsx")).toContain('{ href: "/admin/audit", label: "Audit history" }');
  });
});
describe("scoped to the admin area; audit page stays admin-gated", () => {
  it("the practitioner (non-admin) app nav does NOT expose /admin/audit", () => {
    expect(APP_LAYOUT).not.toMatch(/\/admin\/audit/);
  });
  it("the /admin/audit page remains isAdmin-gated (unchanged)", () => {
    expect(AUDIT_PAGE).toMatch(/isAdmin\(user\)/);
    expect(AUDIT_PAGE).toMatch(/redirect\("\/no-access"\)/);
  });
  it("the /admin layout still gates every admin route on isAdmin (unchanged)", () => {
    expect(ADMIN_LAYOUT).toMatch(/isAdmin\(user\)/);
  });
});
describe("no audit schema / logging / behavior change", () => {
  it("the dashboard card is a plain link — no audit-logging or data mutation", () => {
    expect(ADMIN_HOME).not.toMatch(/logAdminAction|admin_action_events/);
    expect(ADMIN_HOME).not.toMatch(/sendEmail|twilio|sendSms/i);
  });
});
