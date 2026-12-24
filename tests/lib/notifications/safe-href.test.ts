import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { safeInAppHref } from "@/lib/notifications/safe-href";
describe("safeInAppHref", () => {
  it.each([
    ["absolute https URL", "https://evil.example/phish"],
    ["protocol-relative", "//evil.example/phish"],
    ["javascript scheme", "javascript:alert(1)"],
    ["backslash variant", "/\\evil.example/phish"],
    ["backslash after slash-slash", "\\\\evil.example"],
    ["tab inside", "/\t/evil.example"],
    ["uppercase javascript scheme", "JAVASCRIPT:alert(1)"],
    ["data scheme", "data:text/html,<script>1</script>"],
    ["leading space", " /calendar"],
    ["newline then slash", "/\n/evil.example"],
    ["NUL byte", "/\u0000calendar"],
    ["DEL byte", "/\u007fcalendar"],
    ["slash backslash slash", "/\\/evil.example"],
    ["empty", ""],
    ["relative without slash", "clients/1"],
  ])("rejects %s", (_n, href) => {
    expect(safeInAppHref(href)).toBeNull();
  });
  it("rejects non-strings", () => {
    expect(safeInAppHref(null)).toBeNull();
    expect(safeInAppHref(undefined)).toBeNull();
  });
  it.each(["/calendar", "/clients/abc?tab=notes#top", "/"])("keeps %s", (h) => {
    expect(safeInAppHref(h)).toBe(h);
  });
  it("a stored link reaches the browser only through it", () => {
    expect(readFileSync("lib/notifications/destination.ts", "utf8")).toContain("safeInAppHref(n.href)");
    for (const file of ["app/(app)/notifications/page.tsx", "app/(app)/notifications/[id]/page.tsx", "app/(app)/notifications/HistoryRow.tsx", "app/(app)/NotificationsPanel.tsx"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/\b(n|notification)\.href\b/);
    }
  });
});
