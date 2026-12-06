import { describe, expect, it } from "vitest";
import {
  safeReturnPath,
  DEFAULT_RETURN_PATH,
} from "@/lib/google-calendar/config";

describe("safeReturnPath — open-redirect allowlist", () => {
  it("honors the allow-listed settings paths", () => {
    expect(safeReturnPath("/settings/profile")).toBe("/settings/profile");
    expect(safeReturnPath("/settings/integrations")).toBe("/settings/integrations");
    expect(safeReturnPath("/settings/integrations/google-calendar")).toBe(
      "/settings/integrations/google-calendar",
    );
  });

  it("falls back to the default for anything else", () => {
    for (const bad of [
      undefined,
      null,
      "",
      "/dashboard",
      "/settings/integrations/../data",
      "https://evil.example.com",
      "//evil.example.com",
      "http://localhost:3000/settings/integrations",
      "/settings/integrations?x=1",
      "javascript:alert(1)",
      "/SETTINGS/INTEGRATIONS",
      "/settings/integrations/google-calendar/",
      "/settings/integrations/marketing",
    ]) {
      expect(safeReturnPath(bad as string | null | undefined)).toBe(DEFAULT_RETURN_PATH);
    }
  });

  it("the default is a settings path (never an external URL)", () => {
    expect(DEFAULT_RETURN_PATH.startsWith("/settings/")).toBe(true);
  });
});
